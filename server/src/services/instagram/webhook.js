import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { CHANNEL, EVENT_TYPE } from "../../lib/constants.js";
import { decryptSecret } from "../../lib/crypto.js";
import { logger } from "../../lib/logger.js";
import { upsertInstagramContact } from "../contacts/service.js";
import { findOrCreateConversation, recordConversationActivity } from "../conversations/service.js";
import { persistInboundMessage } from "../messages/service.js";
import { instagramWebhookSecrets } from "../settings/index.js";
import { verifySignature } from "../webhooks/verify.js";
import { enqueueInboundEvent } from "../workers/index.js";
import { getSender } from "./api.js";

/**
 * Inbound Instagram events: verify, store, and turn direct messages into the
 * same contact / conversation / message records WhatsApp uses.
 */

/**
 * May this delivery speak for this account? Only the account's own organization
 * decides: another tenant's app secret never counts.
 */
async function isTrusted({ rawBody, signature, account }) {
  const secrets = await instagramWebhookSecrets({ organizationId: account.organizationId });
  // Unsigned events are accepted only on a development machine with no secret.
  if (secrets.length === 0) return !env.isProduction;
  return secrets.some((secret) => verifySignature(rawBody, signature, secret));
}

/** Label for the logs page. */
function eventTypeOf(entry) {
  if (entry.changes?.some((change) => change?.field === "comments")) return EVENT_TYPE.COMMENT_RECEIVED;
  if (entry.messaging?.some((item) => item?.message && !item.message.is_echo)) return EVENT_TYPE.MESSAGE_RECEIVED;
  if (entry.messaging?.some((item) => item?.message)) return EVENT_TYPE.MESSAGE_SENT;
  return EVENT_TYPE.MESSAGE_STATUS;
}

/** A message someone sent us: not our own echo, a deletion or a read receipt. */
function isIncoming(item, igUserId) {
  const message = item?.message;
  return Boolean(
    message?.mid &&
      !message.is_echo &&
      !message.is_self &&
      !message.is_deleted &&
      item.sender?.id &&
      String(item.sender.id) !== igUserId,
  );
}

/** Instagram's attachment names, as our stored message types. */
const ATTACHMENT_TYPES = {
  image: "image",
  video: "video",
  audio: "audio",
  file: "document",
  template: "template",
};

function normalize(item) {
  const { message } = item;
  const attachment = message.attachments?.[0];
  const type = message.text ? "text" : (ATTACHMENT_TYPES[attachment?.type] ?? "unknown");
  const card = attachment?.payload?.generic?.elements?.[0];
  return {
    externalMessageId: message.mid,
    type,
    text: message.text ?? card?.title ?? null,
    media: attachment?.payload?.url ? { link: attachment.payload.url } : null,
    timestamp: new Date(Number(item.timestamp) || Date.now()),
    raw: item,
  };
}

/** A missing name must never lose a message. */
async function senderName(account, id) {
  try {
    const sender = await getSender({ id, accessToken: decryptSecret(account.accessToken) });
    return sender.name || (sender.username ? `@${sender.username}` : null);
  } catch (error) {
    logger.warn("Could not look up an Instagram sender", { error: error.message });
    return null;
  }
}

async function processMessage(account, item) {
  const { organizationId } = account;
  const normalized = normalize(item);
  const instagramId = String(item.sender.id);
  // Only another business's software sends buttons. Answering it would set two
  // bots talking, so it is shown in the inbox and nothing replies.
  const fromSoftware = normalized.type === "template";

  const earlier = await prisma.message.findUnique({
    where: { externalMessageId: normalized.externalMessageId },
  });
  if (earlier) {
    // Meta redelivered. Re-queue in case the first attempt died before queuing.
    if (!fromSoftware && earlier.organizationId === organizationId && earlier.direction === "inbound") {
      await enqueueInboundEvent({
        organizationId,
        conversationId: earlier.conversationId,
        contactId: earlier.contactId,
        messageId: earlier.id,
        type: EVENT_TYPE.MESSAGE_RECEIVED,
        text: earlier.text,
      });
    }
    return;
  }

  const known = await prisma.contact.findUnique({
    where: { organizationId_instagramId: { organizationId, instagramId } },
  });
  const contact = await upsertInstagramContact({
    organizationId,
    instagramId,
    profileName: known?.profileName ? null : await senderName(account, instagramId),
  });
  const { conversation, created } = await findOrCreateConversation({
    organizationId,
    contactId: contact.id,
    channel: CHANNEL.INSTAGRAM,
    instagramAccountId: account.id,
  });
  const persisted = await persistInboundMessage({
    organizationId,
    contactId: contact.id,
    conversationId: conversation.id,
    channel: CHANNEL.INSTAGRAM,
    instagramAccountId: account.id,
    normalized,
  });
  if (!persisted) return;

  if (!fromSoftware) {
    await enqueueInboundEvent({
      organizationId,
      conversationId: conversation.id,
      contactId: contact.id,
      messageId: persisted.id,
      tags: contact.tags ?? [],
      type: EVENT_TYPE.MESSAGE_RECEIVED,
      text: normalized.text,
      conversationCreated: created,
    });
  }
  await recordConversationActivity(conversation.id, {
    preview: normalized.text ?? `[${normalized.type}]`,
    at: normalized.timestamp,
    incrementUnread: true,
  });
}

/** Comments by other people, on posts of the connected account. */
function incomingComments(entry, account) {
  return (entry.changes ?? [])
    .filter((change) => change?.field === "comments")
    .map(({ value }) => ({
      // Meta's examples name the comment id both ways.
      id: value?.comment_id ?? value?.id,
      fromId: value?.from?.id && String(value.from.id),
      username: value?.from?.username ?? null,
      mediaId: value?.media?.id ?? null,
      text: value?.text ?? "",
    }))
    .filter(
      (comment) =>
        comment.id &&
        comment.fromId &&
        comment.fromId !== account.igUserId &&
        comment.username !== account.username,
    );
}

/** A comment is not a conversation yet: only automation rules act on it. */
function processComment(account, { text, ...comment }) {
  return enqueueInboundEvent({
    organizationId: account.organizationId,
    type: EVENT_TYPE.COMMENT_RECEIVED,
    conversationId: null,
    contactId: null,
    // Keeps one job and one run per comment, however often Meta delivers it.
    messageId: `comment:${comment.id}`,
    text,
    comment: { ...comment, instagramAccountId: account.id },
  });
}

/** One `entry` is one account's events, so each is stored for its own owner. */
async function processEntry(entry, { rawBody, signature }) {
  const account = await prisma.instagramAccount.findFirst({
    where: { igUserId: String(entry?.id), status: "connected" },
  });
  // Nothing is kept for accounts no organization has connected.
  if (!account) {
    logger.warn("Instagram event for an unknown account", { id: String(entry?.id) });
    return "unknown";
  }
  if (!(await isTrusted({ rawBody, signature, account }))) {
    logger.warn("Instagram signature did not match the account's Meta app", { id: String(entry?.id) });
    return "untrusted";
  }

  const externalEventId = createHash("sha256")
    .update(`instagram:${JSON.stringify(entry)}`)
    .digest("hex");
  let event;
  try {
    event = await prisma.webhookEvent.create({
      data: {
        source: "instagram",
        eventType: eventTypeOf(entry),
        externalEventId,
        organizationId: account.organizationId,
        payload: { object: "instagram", entry: [entry] },
      },
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    // A redelivery of an event that never finished is processed again.
    event = await prisma.webhookEvent.findUnique({ where: { externalEventId } });
    if (!event || event.status === "processed" || event.status === "ignored") return "handled";
  }

  const incoming = (entry.messaging ?? []).filter((item) => isIncoming(item, account.igUserId));
  const comments = incomingComments(entry, account);
  const finish = (status, error = null) =>
    prisma.webhookEvent.update({
      where: { id: event.id },
      data: { status, error, processedAt: new Date() },
    });
  try {
    for (const item of incoming) await processMessage(account, item);
    for (const comment of comments) await processComment(account, comment);
  } catch (error) {
    await finish("failed", error.message);
    // Not a 200: Meta must deliver it again.
    throw error;
  }
  await finish(incoming.length || comments.length ? "processed" : "ignored");
  return "handled";
}

/** @returns {Promise<{ accepted: boolean }>} false when no entry could be trusted */
export async function handleInstagramWebhook({ payload, rawBody, signature }) {
  const outcomes = [];
  for (const entry of payload?.entry ?? []) {
    outcomes.push(await processEntry(entry, { rawBody, signature }));
  }
  return { accepted: !outcomes.length || outcomes.some((outcome) => outcome !== "untrusted") };
}
