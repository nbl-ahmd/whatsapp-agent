import { logger } from "../../lib/logger.js";
import { prisma } from "../../db/prisma.js";
import { answeringAi, downloadInbound } from "./inbound-media.js";
import { transcribe } from "./transcribe.js";

/**
 * Voice messages. The words are written onto the stored message before anything
 * else runs, so auto-replies, the medical check, the AI and the inbox all treat
 * a spoken message like a typed one.
 */

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_TEXT = 4000;

/**
 * Write down an incoming voice message. Returns its words, or null when it is
 * not a voice message, the AI is not answering this chat, or it was not clear.
 * Never throws: an unheard message still gets an answer.
 */
export async function hearVoiceMessage({ organizationId, messageId }) {
  const message = await prisma.message.findFirst({
    where: { id: messageId, organizationId, direction: "inbound", type: "audio" },
    include: { conversation: true },
  });
  if (!message) return null;
  if (message.text) return message.text;

  try {
    const ai = await answeringAi({ organizationId, message });
    if (!ai) return null;
    const { data, contentType } = await downloadInbound({ organizationId, message, maxBytes: MAX_BYTES });
    const words = await transcribe({ audio: data, contentType, model: ai.agent.model, config: ai.config });
    if (!words) return null;
    const text = words.slice(0, MAX_TEXT);

    await prisma.message.update({
      where: { id: message.id },
      data: { text, media: { ...message.media, transcribed: true } },
    });
    // Only while this is still the latest message in the list.
    await prisma.conversation.updateMany({
      where: { id: message.conversationId, lastMessagePreview: "[audio]" },
      data: { lastMessagePreview: text.slice(0, 160) },
    });
    return text;
  } catch (error) {
    logger.warn("Could not write down a voice message", { messageId, error: error.message });
    return null;
  }
}
