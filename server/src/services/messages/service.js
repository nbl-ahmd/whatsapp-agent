import { MESSAGE_STATUS, MESSAGE_STATUS_RANK } from "../../lib/constants.js";
import { isUniqueConstraintError, prisma } from "../../db/prisma.js";

/**
 * Persist an inbound message. Returns `null` when the message was already
 * stored (duplicate webhook delivery), which keeps processing idempotent.
 */
export async function persistInboundMessage({
  organizationId,
  contactId,
  conversationId,
  channel = "whatsapp",
  phoneNumberId = null,
  instagramAccountId = null,
  normalized,
}) {
  try {
    return await prisma.message.create({
      data: {
        organizationId,
        contactId,
        conversationId,
        channel,
        phoneNumberId,
        instagramAccountId,
        direction: "inbound",
        type: normalized.type,
        status: MESSAGE_STATUS.RECEIVED,
        externalMessageId: normalized.externalMessageId,
        text: normalized.text ?? undefined,
        media: normalized.media ?? undefined,
        interactive: normalized.interactive ?? undefined,
        location: normalized.location ?? undefined,
        context: normalized.context ?? undefined,
        timestamp: normalized.timestamp,
        raw: normalized.raw,
      },
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) return null;
    throw error;
  }
}

export async function persistOutboundMessage({
  organizationId,
  contactId,
  conversationId,
  channel = "whatsapp",
  phoneNumberId = null,
  instagramAccountId = null,
  type = "text",
  text,
  media,
  template,
  interactive,
  location,
  status = MESSAGE_STATUS.QUEUED,
  idempotencyKey = null,
}) {
  return prisma.message.create({
    data: {
      idempotencyKey,
      organizationId,
      contactId,
      conversationId,
      channel,
      phoneNumberId,
      instagramAccountId,
      direction: "outbound",
      type,
      status,
      text: text ?? undefined,
      media: media ?? undefined,
      template: template ?? undefined,
      interactive: interactive ?? undefined,
      location: location ?? undefined,
      timestamp: new Date(),
    },
  });
}

export async function markMessageSent(id, externalMessageId) {
  return prisma.message.update({
    where: { id },
    data: {
      status: MESSAGE_STATUS.SENT,
      externalMessageId: externalMessageId ?? undefined,
      sentAt: new Date(),
    },
  });
}

export async function markMessageFailed(id, error) {
  return prisma.message.update({
    where: { id },
    data: {
      status: MESSAGE_STATUS.FAILED,
      error: typeof error === "string" ? error : JSON.stringify(error),
    },
  });
}

/**
 * Apply a status webhook (sent/delivered/read/failed). Delivery states are
 * monotonic: an out-of-order `delivered` will not downgrade a `read` message.
 */
export async function updateMessageStatusByExternalId({
  organizationId,
  pricing = null,
  externalMessageId,
  status,
  timestamp,
  error,
}) {
  let message = await prisma.message.findFirst({ where: { externalMessageId, organizationId } });
  if (!message) return null;

  // Kept even from a report that arrives late, when the status below is old news.
  if (pricing && message.pricingCategory !== pricing.pricingCategory) {
    message = await prisma.message.update({ where: { id: message.id }, data: pricing });
  }

  if (status !== MESSAGE_STATUS.FAILED) {
    const currentRank = MESSAGE_STATUS_RANK[message.status] ?? -1;
    const nextRank = MESSAGE_STATUS_RANK[status] ?? -1;
    if (nextRank <= currentRank) return message;
  }

  return prisma.message.update({
    where: { id: message.id },
    data: {
      status,
      error:
        status === MESSAGE_STATUS.FAILED
          ? error
            ? typeof error === "string"
              ? error
              : JSON.stringify(error)
            : "Message failed"
          : undefined,
      sentAt:
        status === MESSAGE_STATUS.SENT && !message.sentAt
          ? (timestamp ?? new Date())
          : undefined,
    },
  });
}

/**
 * Newest N messages for a thread, returned oldest-first for rendering.
 *
 * Querying ascending with a limit would return the *oldest* page, so a long
 * conversation would never show the latest reply. Fetch descending, then
 * reverse the page.
 */
export async function listConversationMessages({
  organizationId,
  conversationId,
  take = 50,
  before = null,
}) {
  const rows = await prisma.message.findMany({
    where: {
      organizationId,
      conversationId,
      ...(before ? { timestamp: { lt: before } } : {}),
    },
    orderBy: { timestamp: "desc" },
    take,
  });

  return rows.reverse();
}
