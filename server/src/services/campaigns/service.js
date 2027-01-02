import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { QUEUE_TOPIC } from "../../lib/constants.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { queue } from "../../lib/queue.js";
import { futureDate } from "../../lib/schedule.js";
import { asString } from "../../lib/validate.js";
import { sendTemplateMessage } from "../messages/outbound.js";
import { assertEnoughMessages, messagesFree } from "../billing/guard.js";
import { isSwitchedOff } from "../plans/index.js";
import { tellTeam } from "../whatsapp/lifecycle.js";

/**
 * Campaigns: one template to many contacts.
 *
 * Only contacts with a recorded opt-in are ever included, and consent is checked
 * again at send time. Each recipient is its own job, attempted at most once.
 */

const audienceWhere = ({ organizationId, tag }) => ({
  organizationId,
  // Not everyone on WhatsApp shows a number; people on Instagram have neither.
  OR: [{ waId: { not: null } }, { whatsappUserId: { not: null } }],
  optedInAt: { not: null },
  optedOutAt: null,
  ...(tag ? { tags: { has: tag } } : {}),
});

async function findCampaign({ organizationId, campaignId }) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, organizationId } });
  if (!campaign) throw new NotFoundError("Campaign not found");
  return campaign;
}

export async function listCampaigns({ organizationId }) {
  const campaigns = await prisma.campaign.findMany({
    where: { organizationId },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const counts = await prisma.campaignRecipient.groupBy({
    by: ["campaignId", "status"],
    where: { campaignId: { in: campaigns.map((campaign) => campaign.id) } },
    _count: true,
  });

  return Promise.all(
    campaigns.map(async (campaign) => ({
      ...campaign,
      counts: Object.fromEntries(
        counts.filter((row) => row.campaignId === campaign.id).map((row) => [row.status, row._count]),
      ),
      audience:
        campaign.status === "draft"
          ? await prisma.contact.count({ where: audienceWhere(campaign) })
          : null,
    })),
  );
}

export async function createCampaign({ organizationId, data, userId = null, req = null }) {
  const phoneNumber = await prisma.whatsAppPhoneNumber.findFirst({
    where: { organizationId, phoneNumberId: String(data.phoneNumberId ?? "") },
  });
  if (!phoneNumber) throw new ValidationError("Choose one of your connected numbers");

  const campaign = await prisma.campaign.create({
    data: {
      organizationId,
      phoneNumberId: phoneNumber.phoneNumberId,
      name: asString(data.name, "name", { required: true, max: 120 }),
      templateName: asString(data.templateName, "templateName", { required: true, max: 512 }),
      language: asString(data.language, "language", { max: 16 }) ?? "en_US",
      tag: asString(data.tag, "tag", { max: 40 }),
    },
  });
  await recordAudit({
    organizationId,
    userId,
    action: "campaign.created",
    entityType: "Campaign",
    entityId: campaign.id,
    req,
  });
  return campaign;
}

/** The current audience, refused if it is not the size the operator saw. */
async function reviewedAudience(campaign, expected) {
  if (await isSwitchedOff(campaign.organizationId, "campaigns")) {
    throw new ForbiddenError("Campaigns are switched off for this account. Contact us to use them.");
  }
  const contacts = await prisma.contact.findMany({
    where: audienceWhere(campaign),
    select: { id: true },
  });
  if (contacts.length === 0) throw new ValidationError("No opted-in contacts match this campaign");
  if (contacts.length !== Number(expected)) {
    throw new ConflictError(`The audience is now ${contacts.length}. Review it and send again.`);
  }
  await assertEnoughMessages(campaign.organizationId, contacts.length);
  return contacts;
}

/** Move a campaign to "sending" exactly once and queue one job per contact. */
async function launch(campaign, fromStatus, contacts) {
  const recipients = await prisma.$transaction(async (tx) => {
    const { count } = await tx.campaign.updateMany({
      where: { id: campaign.id, status: fromStatus },
      data: { status: contacts.length ? "sending" : "sent", startedAt: new Date() },
    });
    if (!count) throw new ConflictError("This campaign has already been started");
    return tx.campaignRecipient.createManyAndReturn({
      data: contacts.map((contact) => ({ campaignId: campaign.id, contactId: contact.id })),
    });
  });
  await enqueueRecipients(campaign.organizationId, recipients);
  return recipients.length;
}

/**
 * Start a draft. The caller states how many people they expect, so a changed
 * audience is never messaged without being seen first.
 */
export async function startCampaign({ organizationId, campaignId, expected, userId = null, req = null }) {
  const campaign = await findCampaign({ organizationId, campaignId });
  const contacts = await reviewedAudience(campaign, expected);
  const recipients = await launch(campaign, "draft", contacts);
  await recordAudit({
    organizationId,
    userId,
    action: "campaign.started",
    entityType: "Campaign",
    entityId: campaign.id,
    metadata: { recipients },
    req,
  });
  return { recipients };
}

/**
 * Send a draft later. The audience is worked out again at that time, so people
 * who opt in or out meanwhile are respected.
 */
export async function scheduleCampaign({
  organizationId,
  campaignId,
  sendAt,
  expected,
  userId = null,
  req = null,
}) {
  const campaign = await findCampaign({ organizationId, campaignId });
  const scheduledAt = futureDate(sendAt);
  await reviewedAudience(campaign, expected);

  const { count } = await prisma.campaign.updateMany({
    where: { id: campaign.id, status: "draft" },
    data: { status: "scheduled", scheduledAt },
  });
  if (!count) throw new ConflictError("Only a draft can be scheduled");

  await recordAudit({
    organizationId,
    userId,
    action: "campaign.scheduled",
    entityType: "Campaign",
    entityId: campaign.id,
    metadata: { scheduledAt },
    req,
  });
  await enqueueStart({ ...campaign, scheduledAt });
  return { scheduledAt };
}

function enqueueStart(campaign) {
  return queue.enqueue(
    QUEUE_TOPIC.CAMPAIGN_START,
    { organizationId: campaign.organizationId, campaignId: campaign.id },
    { dedupeKey: `campaign-start:${campaign.id}`, runAt: campaign.scheduledAt },
  );
}

/** Queue handler: a scheduled campaign has come due. */
export async function startScheduledCampaign({ organizationId, campaignId }) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, organizationId, status: "scheduled" },
  });
  if (!campaign) return;
  if (await isSwitchedOff(organizationId, "campaigns")) {
    await prisma.campaign.update({ where: { id: campaign.id }, data: { status: "cancelled" } });
    return;
  }
  const contacts = await prisma.contact.findMany({
    where: audienceWhere(campaign),
    select: { id: true },
  });
  const free = await messagesFree(organizationId);
  if (free !== null && contacts.length > free) {
    // All or nothing: half an audience is worse than none, and nobody is watching now.
    const { count } = await prisma.campaign.updateMany({
      where: { id: campaign.id, status: "scheduled" },
      data: { status: "cancelled" },
    });
    if (!count) return;
    await recordAudit({
      organizationId,
      actorType: "system",
      action: "campaign.cancelled",
      entityType: "Campaign",
      entityId: campaign.id,
      metadata: { reason: "not enough messages left", people: contacts.length, left: free },
    });
    await tellTeam({
      organizationId,
      subject: `"${campaign.name}" was not sent`,
      text: `It would go to ${contacts.length} people, but your plan has ${free} messages left this month. Nobody received it.`,
      key: `campaign-limit:${campaign.id}`,
      path: "/campaigns",
    });
    return;
  }
  await launch(campaign, "scheduled", contacts);
}

function enqueueRecipients(organizationId, recipients) {
  return Promise.all(
    recipients.map((recipient) =>
      queue.enqueue(
        QUEUE_TOPIC.CAMPAIGN_SEND,
        { organizationId, recipientId: recipient.id },
        { dedupeKey: `campaign:${recipient.id}` },
      ),
    ),
  );
}

export async function cancelCampaign({ organizationId, campaignId, userId = null, req = null }) {
  const campaign = await findCampaign({ organizationId, campaignId });
  const { count } = await prisma.campaign.updateMany({
    where: { id: campaign.id, status: { in: ["draft", "scheduled", "sending"] } },
    data: { status: "cancelled" },
  });
  if (!count) throw new ConflictError("This campaign has already finished");
  await recordAudit({
    organizationId,
    userId,
    action: "campaign.cancelled",
    entityType: "Campaign",
    entityId: campaign.id,
    req,
  });
}

/** Queue handler: send to one recipient. */
export async function sendToRecipient({ organizationId, recipientId }) {
  const recipient = await prisma.campaignRecipient.findFirst({
    where: { id: recipientId, campaign: { organizationId } },
    include: { campaign: true, contact: true },
  });
  if (!recipient || recipient.status !== "pending") return;
  const { campaign, contact } = recipient;
  if (campaign.status !== "sending") return;

  let outcome = { status: "sent", error: null };
  if (!contact.optedInAt || contact.optedOutAt) {
    outcome = { status: "skipped", error: "No longer opted in" };
  } else if (await isSwitchedOff(organizationId, "campaigns")) {
    outcome = { status: "skipped", error: "Campaigns are switched off" };
  } else {
    try {
      await sendTemplateMessage({
        organizationId,
        phoneNumberId: campaign.phoneNumberId,
        contactId: contact.id,
        name: campaign.templateName,
        language: campaign.language,
        idempotencyKey: `campaign:${campaign.id}:${contact.id}`,
      });
    } catch (error) {
      outcome = { status: "failed", error: String(error.message).slice(0, 500) };
    }
  }
  await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: outcome });

  const pending = await prisma.campaignRecipient.count({
    where: { campaignId: campaign.id, status: "pending" },
  });
  if (!pending) {
    await prisma.campaign.updateMany({
      where: { id: campaign.id, status: "sending" },
      data: { status: "sent" },
    });
  }
}

/** Re-queue anything a restart left unqueued; the job key prevents duplicates. */
export async function resumeCampaigns() {
  const stranded = await prisma.campaignRecipient.findMany({
    where: { status: "pending", campaign: { status: "sending" } },
    select: { id: true, campaign: { select: { organizationId: true } } },
  });
  for (const recipient of stranded) {
    await enqueueRecipients(recipient.campaign.organizationId, [recipient]);
  }
  const waiting = await prisma.campaign.findMany({ where: { status: "scheduled" } });
  for (const campaign of waiting) await enqueueStart(campaign);
}
