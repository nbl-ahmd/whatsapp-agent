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

export const SPOKEN_STYLE = `The customer sent a voice message and your reply will be spoken aloud. Answer in one to three short sentences, in the language they spoke. Use no lists, links, symbols or emojis, and do not call offer_choices.
Write the way a friendly person talks on the phone, not the way a newsreader or a notice sounds.
If they spoke Malayalam:
- Write in Malayalam script, in the everyday spoken Malayalam of Kozhikode. Never use formal, written or news Malayalam.
- Use natural Malabar forms where they fit, such as ഇങ്ങള് for നിങ്ങൾ, ഞമ്മള് for നമ്മൾ, ണ്ട് for ഉണ്ട്, and വന്നോളീ for വരൂ. Keep it light, warm and respectful. Do not force slang into every word or use rude slang.
- Keep the English words people really say, such as booking, time, haircut and price, written in Malayalam script.
- Write every number, price, date and time as Malayalam words, because digits are often read out wrong. Never change the amount.
Example of the tone: "ഞായറാഴ്ച ഞമ്മള് തുറക്കുന്ന്ണ്ട്. രാവിലെ പത്ത് മണി തൊട്ട് വൈന്നേരം അഞ്ച് മണി വരെ ഇണ്ടാവും, ഇങ്ങള് വന്നോളീ." It shows tone only: take the facts from the business's own information.`;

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
