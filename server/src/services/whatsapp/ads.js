import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { QUEUE_TOPIC } from "../../lib/constants.js";
import { NotFoundError, ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { queue } from "../../lib/queue.js";
import { asBoolean } from "../../lib/validate.js";
import { resolveMetaAccountContext } from "./context.js";
import { openAdDataset, sendAdEvent } from "./meta-client.js";

/**
 * Ads on Facebook and Instagram that open a WhatsApp chat: which ad someone came from,
 * and what came of it.
 *
 * The report is always kept here. Telling Meta about results is off until the business
 * switches it on, because it shares what its customers did.
 */

const DAY = 86_400_000;
// A result this long after the click is no longer credited to the ad.
const CREDIT_DAYS = 7;

/** Meta's names. A booking is no "Purchase": nobody has paid yet. */
export const AD_RESULT = Object.freeze({ FORM: "LeadSubmitted", BOOKING: "QualifiedLead" });

export async function recordAdClick({ phoneNumber, contactId, message, ad }) {
  await prisma.adClick.createMany({
    data: [
      {
        organizationId: phoneNumber.organizationId,
        whatsappAccountId: phoneNumber.whatsappAccountId,
        contactId,
        messageId: message.id,
        at: message.timestamp,
        ...ad,
      },
    ],
    skipDuplicates: true,
  });
}

/** Credit a result to the last ad this customer came from, if there was one. Never fails the caller. */
export async function recordAdResult({ organizationId, contactId, event, key }) {
  try {
    const click = await prisma.adClick.findFirst({
      where: { organizationId, contactId, at: { gt: new Date(Date.now() - CREDIT_DAYS * DAY) } },
      orderBy: { at: "desc" },
      include: { whatsappAccount: { select: { adDatasetId: true } } },
    });
    if (!click) return;
    const share = Boolean(click.clickId && click.whatsappAccount.adDatasetId);
    const [result] = await prisma.adResult.createManyAndReturn({
      data: [{ organizationId, clickId: click.id, event, sourceKey: key, status: share ? "waiting" : "kept" }],
      skipDuplicates: true,
    });
    if (result && share) {
      await queue.enqueue(QUEUE_TOPIC.AD_RESULT, { organizationId, resultId: result.id }, { dedupeKey: `ad-result:${result.id}` });
    }
  } catch (error) {
    logger.warn("An ad result was not recorded", { organizationId, error: error.message });
  }
}

/** Queue handler. Sent at most once: Meta counts a repeat as a second result. */
export async function sendAdResult({ organizationId, resultId }) {
  const { count } = await prisma.adResult.updateMany({
    where: { id: resultId, organizationId, status: "waiting" },
    data: { status: "sending" },
  });
  if (!count) return;
  const result = await prisma.adResult.findUnique({
    where: { id: resultId },
    include: { click: { include: { whatsappAccount: true } } },
  });
  const account = result.click.whatsappAccount;
  const finish = (data) => prisma.adResult.update({ where: { id: resultId }, data });
  // Switched off while this was waiting.
  if (!account.adDatasetId) return finish({ status: "kept" });
  try {
    const { requestOptions } = await resolveMetaAccountContext({ organizationId, wabaId: account.wabaId });
    await sendAdEvent(
      account.adDatasetId,
      {
        event_name: result.event,
        event_time: Math.floor(result.at.getTime() / 1000),
        action_source: "business_messaging",
        messaging_channel: "whatsapp",
        user_data: { whatsapp_business_account_id: account.wabaId, ctwa_clid: result.click.clickId },
      },
      requestOptions,
    );
    await finish({ status: "sent" });
  } catch (error) {
    await finish({ status: "failed", error: String(error.message).slice(0, 300) });
  }
}

/** The last 30 days, ad by ad. */
export async function getAdReport({ organizationId }) {
  const at = { gte: new Date(Date.now() - 30 * DAY) };
  const [clicks, accounts] = await Promise.all([
    prisma.adClick.findMany({ where: { organizationId, at }, orderBy: { at: "desc" }, include: { results: true } }),
    prisma.whatsAppAccount.findMany({
      where: { organizationId, wabaId: { not: null } },
      select: { id: true, name: true, adDatasetId: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const ads = new Map();
  for (const click of clicks) {
    const key = click.adId ?? click.headline ?? "unknown";
    const ad = ads.get(key) ?? { id: key, headline: click.headline, url: click.url, people: new Set(), forms: 0, bookings: 0, failed: 0 };
    ad.people.add(click.contactId);
    for (const { event, status } of click.results) {
      if (event === AD_RESULT.FORM) ad.forms += 1;
      if (event === AD_RESULT.BOOKING) ad.bookings += 1;
      if (status === "failed") ad.failed += 1;
    }
    ads.set(key, ad);
  }
  return {
    ads: [...ads.values()].map((ad) => ({ ...ad, people: ad.people.size })).sort((a, b) => b.people - a.people),
    accounts: accounts.map(({ id, name, adDatasetId }) => ({ id, name, sharing: Boolean(adDatasetId) })),
  };
}

export async function setAdSharing({ organizationId, accountId, share, userId = null, req = null }) {
  const on = asBoolean(share, "share") ?? false;
  const account = await prisma.whatsAppAccount.findFirst({ where: { id: String(accountId ?? ""), organizationId } });
  if (!account) throw new NotFoundError("WhatsApp account not found");
  let adDatasetId = null;
  if (on) {
    const { requestOptions, wabaId } = await resolveMetaAccountContext({ organizationId, wabaId: account.wabaId });
    const dataset = await openAdDataset(wabaId, requestOptions);
    adDatasetId = dataset?.id ? String(dataset.id) : null;
    if (!adDatasetId) throw new ValidationError("Meta did not open a place for ad results. Try again later.");
  }
  await prisma.whatsAppAccount.update({ where: { id: account.id }, data: { adDatasetId } });
  await recordAudit({
    organizationId,
    userId,
    action: on ? "whatsapp.ads.sharing_on" : "whatsapp.ads.sharing_off",
    entityType: "WhatsAppAccount",
    entityId: account.id,
    req,
  });
  return { sharing: on };
}
