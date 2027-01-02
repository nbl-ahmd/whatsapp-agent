import { CONVERSATION_MODE, CONVERSATION_STATUS } from "../lib/constants.js";
import { asBoolean, asEnum, asInt, asString } from "../lib/validate.js";
import { endLiveCalls } from "../services/calls/index.js";
import {
  assignConversation,
  countFailedByAi,
  getConversationDetail,
  listConversations,
  listWaiting,
  markConversationRead,
  returnFailedToAi,
  setConversationMode,
  setConversationStatus,
} from "../services/conversations/service.js";
import { listConversationMessages } from "../services/messages/service.js";
import { uploadAttachment } from "../services/messages/attachments.js";
import { replyToConversation } from "../services/messages/reply.js";
import { created, ok } from "../utils/http.js";

export async function index(req, res) {
  const conversations = await listConversations({
    organizationId: req.auth.organizationId,
    status: asEnum(req.query.status, "status", Object.values(CONVERSATION_STATUS)),
    mode: asEnum(req.query.mode, "mode", Object.values(CONVERSATION_MODE)),
    search: asString(req.query.search, "search", { max: 120 }),
    assignedUserId: asString(req.query.assignedUserId, "assignedUserId", { max: 64 }),
    unreadOnly: asBoolean(req.query.unread, "unread") ?? false,
    take: asInt(req.query.limit, "limit", { min: 1, max: 500, fallback: 50 }),
  });

  return ok(res, { conversations });
}

export async function waiting(req, res) {
  return ok(res, await listWaiting({ organizationId: req.auth.organizationId }));
}

/** Chats a person has only because the AI failed. */
export async function aiFailed(req, res) {
  return ok(res, { total: await countFailedByAi({ organizationId: req.auth.organizationId }) });
}

export async function returnAiFailed(req, res) {
  const { organizationId, userId } = req.auth;
  return ok(res, { returned: await returnFailedToAi({ organizationId, userId, req }) });
}

export async function show(req, res) {
  const conversation = await getConversationDetail({
    organizationId: req.auth.organizationId,
    conversationId: req.params.id,
  });
  return ok(res, { conversation });
}

export async function messages(req, res) {
  // Reading a thread is the moment it stops being new.
  await markConversationRead({
    organizationId: req.auth.organizationId,
    conversationId: req.params.id,
  });

  const list = await listConversationMessages({
    organizationId: req.auth.organizationId,
    conversationId: req.params.id,
    take: asInt(req.query.limit, "limit", { min: 1, max: 500, fallback: 50 }),
  });

  return ok(res, { messages: list });
}

/** The body is the file itself. Its name comes with the reply, not in the address, which is logged. */
export async function attach(req, res) {
  const result = await uploadAttachment({
    organizationId: req.auth.organizationId,
    conversationId: req.params.id,
    contentType: req.get("content-type"),
    contentLength: Number(req.get("content-length")) || 0,
    body: req,
  });
  return created(res, result);
}

export async function reply(req, res) {
  const result = await replyToConversation({
    organizationId: req.auth.organizationId,
    conversationId: req.params.id,
    userId: req.auth.userId,
    type: req.body?.type ?? "text",
    text: req.body?.text,
    media: req.body?.media,
    template: req.body?.template,
    interactive: req.body?.interactive,
    clientMessageId: req.body?.clientMessageId,
    req,
  });
  return created(res, result);
}

export async function updateMode(req, res) {
  const conversation = await setConversationMode({
    organizationId: req.auth.organizationId,
    conversationId: req.params.id,
    mode: asEnum(req.body?.mode, "mode", Object.values(CONVERSATION_MODE), { required: true }),
    userId: req.auth.userId,
  });
  // A person is answering now, so the AI must not keep talking on the phone.
  if (conversation.mode !== CONVERSATION_MODE.AI) void endLiveCalls(conversation);
  return ok(res, { conversation });
}

export async function updateStatus(req, res) {
  const conversation = await setConversationStatus({
    organizationId: req.auth.organizationId,
    conversationId: req.params.id,
    status: asEnum(req.body?.status, "status", Object.values(CONVERSATION_STATUS), { required: true }),
  });
  return ok(res, { conversation });
}

export async function assign(req, res) {
  const conversation = await assignConversation({
    organizationId: req.auth.organizationId,
    conversationId: req.params.id,
    userId: req.body?.userId === null ? null : asString(req.body?.userId, "userId", { max: 64 }),
  });
  return ok(res, { conversation });
}

export async function read(req, res) {
  const conversation = await markConversationRead({
    organizationId: req.auth.organizationId,
    conversationId: req.params.id,
  });
  return ok(res, { conversation });
}
