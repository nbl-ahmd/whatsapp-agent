import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { CHANNEL, EVENT_TYPE } from "../../lib/constants.js";
import { decryptSecret } from "../../lib/crypto.js";
import { logger } from "../../lib/logger.js";
import { upsertInstagramContact } from "../contacts/service.js";
import { findOrCreateConversation, recordConversationActivity } from "../conversations/service.js";
import { persistInboundMessage } from "../messages/service.js";
import { verifySignature } from "../webhooks/verify.js";
import { enqueueInboundEvent } from "../workers/index.js";
import { getSender } from "./api.js";

/**
 * Inbound Instagram events: verify, store, and turn direct messages into the
 * same contact / conversation / message records WhatsApp uses.
 */

/**
 * Meta's docs do not say which app secret signs Instagram deliveries, so either
 * of this app's two is accepted, and the log shows which one it was.
 */
export function verifyInstagramSignature(rawBody, header) {
  if (verifySignature(rawBody, header, env.instagram.appSecret)) return "instagram";
  if (verifySignature(rawBody, header, env.instagram.altSecret)) return "meta";
  if (verifySignature(rawBody, header, env.meta.appSecret)) return "meta";
  logger.warn("Instagram signature did not match", {
    instagramSecretSet: Boolean(env.instagram.appSecret),
    metaSecretSet: Boolean(env.instagram.altSecret || env.meta.appSecret),
  });
  return null;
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

const MEDIA_TYPES = ["image", "video", "audio", "file"];

function normalize(item) {
  const { message } = item;
  const attachment = message.attachments?.[0];
  const type = message.text
    ? "text"
    : MEDIA_TYPES.includes(attachment?.type)
      ? attachment.type
      : "unsupported";
  return {
    externalMessageId: message.mid,
    type,
    text: message.text ?? null,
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

  const earlier = await prisma.message.findUnique({
    where: { externalMessageId: normalized.externalMessageId },
  });
  if (earlier) {
    // Meta redelivered. Re-queue in case the first attempt died before queuing.
    if (earlier.organizationId === organizationId && earlier.direction === "inbound") {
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
async function processEntry(entry) {
  const account = await prisma.instagramAccount.findFirst({
    where: { igUserId: String(entry?.id), status: "connected" },
  });
  // Nothing is kept for accounts no organization has connected.
  if (!account) {
    logger.warn("Instagram event for an unknown account", { id: String(entry?.id) });
    return;
  }

  const externalEventId = createHash("sha256")
    .update(`instagram:${JSON.stringify(entry)}`)
    .digest("hex");
  let event;
  try {
    event = await prisma.webhookEvent.create({
      data: {
        source: "instagram",
        externalEventId,
        organizationId: account.organizationId,
        payload: { object: "instagram", entry: [entry] },
      },
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    // A redelivery of an event that never finished is processed again.
    event = await prisma.webhookEvent.findUnique({ where: { externalEventId } });
    if (!event || event.status === "processed" || event.status === "ignored") return;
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
}

export async function handleInstagramWebhook({ payload }) {
  for (const entry of payload?.entry ?? []) await processEntry(entry);
}
