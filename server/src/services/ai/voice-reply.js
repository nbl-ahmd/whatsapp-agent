import { CHANNEL } from "../../lib/constants.js";
import { logger } from "../../lib/logger.js";
import { uploadVoice } from "../messages/outbound.js";
import { canSpeak, speak } from "./speech.js";

/** Meta said no, so nothing reached the customer. A timeout does not tell us that. */
export function wasRefused(error) {
  const status = error?.details?.status;
  return status >= 400 && status < 500;
}

/** Answer a voice message with a voice message. Anything unsuitable stays text. */

const MAX_CHARACTERS = 400;
// WhatsApp shows a download arrow instead of a play button above this.
const MAX_BYTES = 512 * 1024;

export const SPOKEN_STYLE =
  "The customer sent a voice message and your reply will be spoken aloud. Answer in one to three short sentences, in the language they spoke. Use no lists, links, symbols or emojis, and do not call offer_choices.";

/** Will this reply be spoken? Decided before the AI writes, so it can write for the ear. */
export function willSpeak({ conversation, trigger, switches, config }) {
  return (
    Boolean(switches.voiceReplies) &&
    conversation.channel === CHANNEL.WHATSAPP &&
    trigger?.type === "audio" &&
    Boolean(trigger.text) &&
    canSpeak(config)
  );
}

/** The words to say, or null when the reply only makes sense written down. */
export function speakable(text) {
  const written = String(text ?? "").trim();
  if (/https?:\/\/|www\.|\S@\S+\.\S/i.test(written)) return null;
  if ((written.match(/^\s*([-*•]|\d+[.)])\s+/gm) ?? []).length > 1) return null;
  const words = written
    .replace(/[*_~`]+/g, "")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{1F3FB}-\u{1F3FF}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return words && words.length <= MAX_CHARACTERS ? words : null;
}

/**
 * An uploaded recording ready to send as `media`, or the `problem` that means
 * sending text instead. Never throws.
 */
export async function prepareVoiceReply({ organizationId, conversation, text, config }) {
  const words = speakable(text);
  if (!words) return { problem: "better written down" };
  try {
    const audio = await speak({ text: words, config });
    if (audio.length > MAX_BYTES) return { problem: "recording too large" };
    const id = await uploadVoice({ organizationId, phoneNumberId: conversation.phoneNumberId, audio });
    return id ? { media: { id, voice: true } } : { problem: "practice number" };
  } catch (error) {
    logger.warn("Could not speak a reply; sending text", { conversationId: conversation.id, error: error.message });
    return { problem: error.message };
  }
}
