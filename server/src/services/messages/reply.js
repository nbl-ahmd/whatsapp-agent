import { endLiveCalls } from "../calls/index.js";
import { CONVERSATION_MODE } from "../../lib/constants.js";
import { recordAudit } from "../../lib/audit.js";
import { ValidationError } from "../../lib/errors.js";
import { getConversationDetail, markConversationRead, setConversationMode } from "../conversations/service.js";
import { asString } from "../../lib/validate.js";
import { openTicket } from "./attachments.js";
import { sendToConversation, showRead } from "./outbound.js";

const CAPTION_MAX = 1024;

/**
 * A human reply from the inbox.
 *
 * Replying is a take-over: the conversation switches to `human` mode in the same
 * call, so the AI cannot answer over the top of a teammate.
 */
export async function replyToConversation({
  organizationId,
  conversationId,
  userId,
  type = "text",
  text,
  media,
  template,
  interactive,
  clientMessageId = null,
  req = null,
}) {
  const conversation = await getConversationDetail({ organizationId, conversationId });

  if (type === "text") {
    const body = String(text ?? "").trim();
    if (!body) throw new ValidationError("Message text is required");
    if (body.length > 4096) throw new ValidationError("Message text must be at most 4096 characters");
  }

  if (media?.id) throw new ValidationError("Upload the file first, then send it");
  if (String(media?.caption ?? "").length > CAPTION_MAX) {
    throw new ValidationError(`A caption must be at most ${CAPTION_MAX} characters`);
  }
  if (media?.upload) {
    const file = openTicket({ organizationId, conversationId, upload: media.upload });
    type = file.type;
    media = { id: file.id, caption: media.caption, filename: file.type === "document" ? media.filename : null };
  }

  // Whoever answers has read it.
  const ticks = showRead({ organizationId, conversation });
  const { message } = await sendToConversation({
    organizationId,
    conversation,
    contact: conversation.contact,
    typedByPerson: true,
    type,
    text,
    media,
    template,
    interactive,
    idempotencyKey: clientMessageId ? `client:${asString(clientMessageId, "clientMessageId", { max: 100 })}` : null,
  });

  const taken = await setConversationMode({
    organizationId,
    conversationId,
    mode: CONVERSATION_MODE.HUMAN,
    userId,
  });
  void endLiveCalls(taken);
  await markConversationRead({ organizationId, conversationId });
  await ticks;

  await recordAudit({
    organizationId,
    userId,
    action: "conversation.replied",
    entityType: "Conversation",
    entityId: conversationId,
    metadata: { messageId: message.id, type, mode: "human" },
    req,
  });

  return { message, conversationId };
}
