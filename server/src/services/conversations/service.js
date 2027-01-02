import { CONVERSATION_MODE, CONVERSATION_STATUS, QUEUE_TOPIC } from "../../lib/constants.js";
import { NotFoundError, ValidationError } from "../../lib/errors.js";
import { recordAudit } from "../../lib/audit.js";
import { logger } from "../../lib/logger.js";
import { queue } from "../../lib/queue.js";
import { prisma } from "../../db/prisma.js";
import { notifyAboutChat } from "../push/index.js";

/**
 * Conversation lifecycle. A conversation is owned by exactly one responder at a
 * time (`ai` | `human` | `paused`); switching to `human` is what stops the AI.
 */

/**
 * Find the open conversation for a contact + phone number, or create one.
 * Conversations are tenant-scoped.
 */
export async function findOrCreateConversation({
  organizationId,
  contactId,
  channel = "whatsapp",
  phoneNumberId = null,
  instagramAccountId = null,
}) {
  // Nulls, not undefined: Prisma would silently drop an undefined filter.
  const account = { channel, phoneNumberId, instagramAccountId };
  const existing = await prisma.conversation.findFirst({
    where: {
      organizationId,
      contactId,
      ...account,
      status: { not: CONVERSATION_STATUS.CLOSED },
    },
    orderBy: { createdAt: "desc" },
  });

  if (existing) return { conversation: existing, created: false };

  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId, ...account },
  });
  return { conversation, created: true };
}

const HANDOFF = "handoff";
/** Why a chat was handed over when the AI itself broke. Saved on the chat, so it finds them again. */
export const AI_FAILED = "The AI could not answer";
/** How long the team has to answer before they get an email. */
export const WAITING_EMAIL_AFTER_MS = 5 * 60_000;
// Older than this, a chat nobody closed is no longer someone waiting.
const WAITING_DAYS = 7;

/**
 * Update denormalized conversation activity after a message is persisted.
 */
export async function recordConversationActivity(
  conversationId,
  { preview, at, incrementUnread = false, resetUnread = false } = {},
) {
  return prisma.conversation.update({
    where: { id: conversationId },
    data: {
      lastMessageAt: at ?? new Date(),
      lastMessagePreview: preview ? String(preview).slice(0, 160) : undefined,
      unreadCount: resetUnread ? 0 : incrementUnread ? { increment: 1 } : undefined,
    },
  });
}

export function getConversation({ organizationId, conversationId }) {
  return prisma.conversation.findFirst({
    where: { id: conversationId, organizationId },
  });
}

/** Conversation plus the records the inbox needs to render a thread header. */
export async function getConversationDetail({ organizationId, conversationId }) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, organizationId },
    include: {
      contact: true,
      phoneNumber: true,
      instagramAccount: { select: { username: true } },
      assignedUser: { select: { id: true, name: true, email: true } },
    },
  });

  if (!conversation) throw new NotFoundError("Conversation not found");
  return conversation;
}

export async function listConversations({
  organizationId,
  status,
  mode,
  search = null,
  assignedUserId = null,
  unreadOnly = false,
  take = 50,
}) {
  const where = { organizationId };

  if (status) where.status = status;
  if (mode) where.mode = mode;
  if (unreadOnly) where.unreadCount = { gt: 0 };
  if (assignedUserId) where.assignedUserId = assignedUserId;

  if (search) {
    where.OR = [
      { contact: { name: { contains: search, mode: "insensitive" } } },
      { contact: { profileName: { contains: search, mode: "insensitive" } } },
      { contact: { waId: { contains: search } } },
      { lastMessagePreview: { contains: search, mode: "insensitive" } },
    ];
  }

  const query = {
    include: {
      contact: {
        select: { id: true, name: true, profileName: true, waId: true, instagramId: true, tags: true },
      },
      assignedUser: { select: { id: true, name: true, email: true } },
      instagramAccount: { select: { username: true } },
    },
    orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    take,
  };

  // The newest chats, plus everyone still waiting for a person. Without the second
  // list, the customer who has waited longest is the first to drop off the page.
  const [recent, waiting] = await Promise.all([
    prisma.conversation.findMany({ ...query, where }),
    prisma.conversation.findMany({
      ...query,
      where: { AND: [where, { mode: CONVERSATION_MODE.HUMAN, status: { not: CONVERSATION_STATUS.CLOSED } }] },
      orderBy: [{ lastMessageAt: "asc" }],
      take: 100,
    }),
  ]);
  const shown = new Set(recent.map((conversation) => conversation.id));
  return [...recent, ...waiting.filter((conversation) => !shown.has(conversation.id))];
}

export const customerName = (contact) =>
  contact.name || contact.profileName || (contact.waId ? `+${contact.waId}` : "Customer");

/** Look at this hand-off again in a few minutes (see waitingEmail.js). */
async function scheduleWaitingEmail({ organizationId, conversationId, at }) {
  try {
    await queue.enqueue(
      QUEUE_TOPIC.WAITING_EMAIL,
      { organizationId, conversationId, at },
      {
        dedupeKey: `waiting-email:${conversationId}:${at}`,
        runAt: new Date(Date.parse(at) + WAITING_EMAIL_AFTER_MS),
      },
    );
  } catch (error) {
    // The hand-off matters more than the email about it.
    logger.warn("Could not schedule the email about a waiting chat", { conversationId, error: error.message });
  }
}

/** Chats a person has to answer: handed over by the AI, or written in since. */
export async function listWaiting({ organizationId, take = 20 }) {
  const unread = await prisma.conversation.count({ where: { organizationId, unreadCount: { gt: 0 } } });
  const chats = await prisma.conversation.findMany({
    where: {
      organizationId,
      mode: CONVERSATION_MODE.HUMAN,
      status: { not: CONVERSATION_STATUS.CLOSED },
      lastMessageAt: { gte: new Date(Date.now() - WAITING_DAYS * 24 * 60 * 60_000) },
    },
    select: {
      id: true,
      channel: true,
      variables: true,
      lastMessageAt: true,
      lastMessagePreview: true,
      contact: { select: { name: true, profileName: true, waId: true } },
      messages: { orderBy: [{ timestamp: "desc" }, { createdAt: "desc" }], take: 1, select: { direction: true } },
    },
    orderBy: { lastMessageAt: "desc" },
    take: 200,
  });
  const waiting = chats.filter((chat) => chat.variables?.[HANDOFF] || chat.messages[0]?.direction === "inbound");
  return {
    total: waiting.length,
    unread,
    chats: waiting.slice(0, take).map((chat) => ({
      id: chat.id,
      channel: chat.channel,
      name: customerName(chat.contact),
      reason: chat.variables?.[HANDOFF]?.reason ?? null,
      preview: chat.lastMessagePreview,
      at: chat.lastMessageAt,
    })),
  };
}

/**
 * Switch the active responder. This is the control that makes AI and humans
 * mutually exclusive for a conversation.
 */
export async function setConversationMode({ organizationId, conversationId, mode, userId = null, reason = null }) {
  if (!Object.values(CONVERSATION_MODE).includes(mode)) {
    throw new ValidationError(`mode must be one of: ${Object.values(CONVERSATION_MODE).join(", ")}`);
  }

  const conversation = await getConversation({ organizationId, conversationId });
  if (!conversation) throw new NotFoundError("Conversation not found");

  const data = { mode };

  // Taking over is itself a status event: the conversation is being worked on.
  if (mode === CONVERSATION_MODE.HUMAN) {
    data.status = CONVERSATION_STATUS.PENDING;
    if (userId) {
      data.unreadCount = 0;
      data.assignedUserId = conversation.assignedUserId ?? userId;
    }
  }

  // The customer is not told that the AI stepped aside, so the team must be.
  // This note stays until a person answers, takes over or gives the chat back.
  const { [HANDOFF]: waiting, ...variables } = conversation.variables ?? {};
  if (mode === CONVERSATION_MODE.HUMAN && !userId) {
    // Asked for again while still waiting: the same hand-off, so the same start.
    const since = conversation.mode === CONVERSATION_MODE.HUMAN ? waiting?.at : null;
    const at = since ?? new Date().toISOString();
    data.variables = { ...variables, [HANDOFF]: { reason: String(reason ?? "Needs a person").slice(0, 200), at } };
    // First, so that stopping between the two never loses the email.
    if (!since) await scheduleWaitingEmail({ organizationId, conversationId, at });
  } else if (waiting) {
    data.variables = variables;
  }

  const updated = await prisma.conversation.update({ where: { id: conversation.id }, data });
  const at = updated.variables?.[HANDOFF]?.at;
  if (at && at !== waiting?.at) await notifyAboutChat({ organizationId, conversationId, kind: "handoff", key: `${conversationId}:${at}` });
  return updated;
}

/** Chats a person has only because the AI failed. Once someone answers, the note is gone. */
export function countFailedByAi({ organizationId }) {
  return prisma.conversation.count({
    where: {
      organizationId,
      mode: CONVERSATION_MODE.HUMAN,
      status: { not: CONVERSATION_STATUS.CLOSED },
      variables: { path: [HANDOFF, "reason"], equals: AI_FAILED },
    },
  });
}

/**
 * Give those chats back to the AI. It answers from the customer's next message.
 * One statement, so a chat someone takes over at this moment stays theirs.
 */
export async function returnFailedToAi({ organizationId, userId = null, req = null }) {
  const returned = await prisma.$executeRaw`
    UPDATE "Conversation"
    SET "mode" = 'ai', "variables" = "variables" - ${HANDOFF}::text, "updatedAt" = now()
    WHERE "organizationId" = ${organizationId}
      AND "mode" = 'human'
      AND "status" <> 'closed'
      AND "variables" #>> ARRAY[${HANDOFF}::text, 'reason'] = ${AI_FAILED}`;
  if (returned > 0) {
    await recordAudit({
      organizationId,
      userId,
      action: "conversation.returned_to_ai",
      entityType: "Conversation",
      metadata: { count: returned },
      req,
    });
  }
  return returned;
}

/**
 * The owner answered from their own phone. That is a take-over: the AI steps aside
 * until someone gives the chat back, and nobody has to be called to it.
 */
export async function answeredOnPhone({ conversation, preview, at }) {
  const { [HANDOFF]: _waiting, ...variables } = conversation.variables ?? {};
  return prisma.conversation.update({
    where: { id: conversation.id },
    data: {
      mode: CONVERSATION_MODE.HUMAN,
      status: CONVERSATION_STATUS.PENDING,
      variables,
      unreadCount: 0,
      lastMessageAt: at,
      lastMessagePreview: String(preview).slice(0, 160),
    },
  });
}

export async function assignConversation({ organizationId, conversationId, userId }) {
  const conversation = await getConversation({ organizationId, conversationId });
  if (!conversation) throw new NotFoundError("Conversation not found");

  if (userId) {
    const user = await prisma.user.findFirst({ where: { id: userId, organizationId } });
    if (!user) throw new NotFoundError("Team member not found");
  }

  return prisma.conversation.update({
    where: { id: conversation.id },
    data: { assignedUserId: userId ?? null },
  });
}

export async function setConversationStatus({ organizationId, conversationId, status }) {
  if (!Object.values(CONVERSATION_STATUS).includes(status)) {
    throw new ValidationError(
      `status must be one of: ${Object.values(CONVERSATION_STATUS).join(", ")}`,
    );
  }

  const conversation = await getConversation({ organizationId, conversationId });
  if (!conversation) throw new NotFoundError("Conversation not found");

  return prisma.conversation.update({
    where: { id: conversation.id },
    data: { status, ...(status === CONVERSATION_STATUS.CLOSED ? { mode: CONVERSATION_MODE.PAUSED } : {}) },
  });
}

export async function markConversationRead({ organizationId, conversationId }) {
  const conversation = await getConversation({ organizationId, conversationId });
  if (!conversation) throw new NotFoundError("Conversation not found");

  if (conversation.unreadCount === 0) return conversation;
  return prisma.conversation.update({
    where: { id: conversation.id },
    data: { unreadCount: 0 },
  });
}

/** Merge workflow/AI variables onto the conversation (used by set_variable). */
export async function setConversationVariables({ organizationId, conversationId, variables }) {
  const conversation = await getConversation({ organizationId, conversationId });
  if (!conversation) throw new NotFoundError("Conversation not found");

  const current =
    conversation.variables && typeof conversation.variables === "object" ? conversation.variables : {};

  return prisma.conversation.update({
    where: { id: conversation.id },
    data: { variables: { ...current, ...variables } },
  });
}
