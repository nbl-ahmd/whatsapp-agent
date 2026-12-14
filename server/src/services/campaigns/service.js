import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { QUEUE_TOPIC } from "../../lib/constants.js";
import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { queue } from "../../lib/queue.js";
import { asString } from "../../lib/validate.js";
import { sendTemplateMessage } from "../messages/outbound.js";

/**
 * Campaigns: one template to many contacts.
 *
 * Only contacts with a recorded opt-in are ever included, and consent is checked
 * again at send time. Each recipient is its own job, attempted at most once.
 */

const audienceWhere = ({ organizationId, tag }) => ({
  organizationId,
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

/**
 * Start a draft. The caller states how many people they expect, so a changed
 * audience is never messaged without being seen first.
 */
export async function startCampaign({ organizationId, campaignId, expected, userId = null, req = null }) {
  const campaign = await findCampaign({ organizationId, campaignId });
  const contacts = await prisma.contact.findMany({
    where: audienceWhere(campaign),
    select: { id: true },
  });
  if (contacts.length === 0) throw new ValidationError("No opted-in contacts match this campaign");
  if (contacts.length !== Number(expected)) {
    throw new ConflictError(`The audience is now ${contacts.length}. Review it and send again.`);
  }

  const recipients = await prisma.$transaction(async (tx) => {
    const { count } = await tx.campaign.updateMany({
      where: { id: campaign.id, status: "draft" },
      data: { status: "sending", startedAt: new Date() },
    });
    if (!count) throw new ConflictError("This campaign has already been started");
    return tx.campaignRecipient.createManyAndReturn({
      data: contacts.map((contact) => ({ campaignId: campaign.id, contactId: contact.id })),
    });
  });

  await recordAudit({
    organizationId,
    userId,
    action: "campaign.started",
    entityType: "Campaign",
    entityId: campaign.id,
    metadata: { recipients: recipients.length },
    req,
  });
  await enqueueRecipients(organizationId, recipients);
  return { recipients: recipients.length };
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
    where: { id: campaign.id, status: { in: ["draft", "sending"] } },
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
  } else {
    try {
      await sendTemplateMessage({
        organizationId,
        phoneNumberId: campaign.phoneNumberId,
        to: contact.waId,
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
}
