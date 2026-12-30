import { CONVERSATION_MODE } from "../../lib/constants.js";
import { ExternalServiceError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { prisma } from "../../db/prisma.js";
import { getChannelSwitches } from "../channels/index.js";
import { hasCredits } from "../billing/credits.js";
import { assertWithinPlan, isSwitchedOff } from "../plans/index.js";
import { getAiConfig } from "../settings/index.js";
import { openMessageMedia } from "../whatsapp/media.js";
import { transcribe } from "./transcribe.js";

/**
 * Voice messages. The words are written onto the stored message before anything
 * else runs, so auto-replies, the medical check, the AI and the inbox all treat
 * a spoken message like a typed one.
 */

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_TEXT = 4000;
const DOWNLOAD_TIMEOUT_MS = 20_000;
// Instagram gives us a link. Only Meta's own file servers are ever fetched: a
// business holding its own app secret could sign a payload naming any address.
const META_HOSTS = [".fbsbx.com", ".fbcdn.net", ".cdninstagram.com"];

async function collect(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new ExternalServiceError("The voice message is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function downloadLink(link) {
  let url = new URL(link);
  for (let hop = 0; hop < 3; hop += 1) {
    if (url.protocol !== "https:" || !META_HOSTS.some((host) => url.hostname.endsWith(host))) {
      throw new ExternalServiceError("The voice message is not on a Meta file server");
    }
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (next) {
      url = new URL(next, url);
      continue;
    }
    if (!response.ok || !response.body) {
      throw new ExternalServiceError(`Could not download the voice message (${response.status})`);
    }
    return { audio: await collect(response.body), contentType: response.headers.get("content-type") };
  }
  throw new ExternalServiceError("The voice message redirected too many times");
}

async function download({ organizationId, message }) {
  if (!message.media?.id && message.media?.link) return downloadLink(message.media.link);
  const { stream, contentType } = await openMessageMedia({ organizationId, messageId: message.id });
  return { audio: await collect(stream), contentType };
}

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
  // Recordings only leave the app when the AI would answer them.
  if (message.conversation.mode !== CONVERSATION_MODE.AI) return null;

  try {
    const [config, switches, agent] = await Promise.all([
      getAiConfig({ organizationId }),
      getChannelSwitches({ organizationId, channel: message.channel }),
      prisma.aIAgent.findFirst({ where: { organizationId, isActive: true }, orderBy: { createdAt: "asc" } }),
    ]);
    if (!config.ready || !switches.ai || !agent) return null;
    if (await isSwitchedOff(organizationId, "ai")) return null;
    if (!(await hasCredits({ organizationId, config }))) return null;
    if (!config.modelFixed) await assertWithinPlan(organizationId, "monthlyMessages");

    const { audio, contentType } = await download({ organizationId, message });
    const words = await transcribe({ audio, contentType, model: agent.model, config });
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
