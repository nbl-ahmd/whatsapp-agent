import { CONVERSATION_MODE } from "../../lib/constants.js";
import { ExternalServiceError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { getChannelSwitches } from "../channels/index.js";
import { hasCredits } from "../billing/credits.js";
import { assertWithinPlan, isSwitchedOff } from "../plans/index.js";
import { getAiConfig } from "../settings/index.js";
import { openMessageMedia } from "../whatsapp/media.js";

/** Fetching what a customer sent, for the parts of the AI that listen and look. */

const DOWNLOAD_TIMEOUT_MS = 20_000;
// Instagram gives us a link. Only Meta's own file servers are ever fetched: a
// business holding its own app secret could sign a payload naming any address.
const META_HOSTS = [".fbsbx.com", ".fbcdn.net", ".cdninstagram.com"];

async function collect(stream, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBytes) throw new ExternalServiceError("The file is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function downloadLink(link, maxBytes) {
  let url = new URL(link);
  for (let hop = 0; hop < 3; hop += 1) {
    if (url.protocol !== "https:" || !META_HOSTS.some((host) => url.hostname.endsWith(host))) {
      throw new ExternalServiceError("The file is not on a Meta file server");
    }
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (next) {
      url = new URL(next, url);
      continue;
    }
    if (!response.ok || !response.body) {
      throw new ExternalServiceError(`Could not download the file (${response.status})`);
    }
    return { data: await collect(response.body, maxBytes), contentType: response.headers.get("content-type") };
  }
  throw new ExternalServiceError("The file redirected too many times");
}

/** The bytes of an incoming attachment. Throws when it is gone or too large. */
export async function downloadInbound({ organizationId, message, maxBytes }) {
  if (!message.media?.id && message.media?.link) return downloadLink(message.media.link, maxBytes);
  const { stream, contentType, contentLength } = await openMessageMedia({ organizationId, messageId: message.id });
  if (contentLength > maxBytes) {
    stream.destroy();
    throw new ExternalServiceError("The file is too large");
  }
  return { data: await collect(stream, maxBytes), contentType };
}

/**
 * The AI settings and agent that will answer this message, or null when none
 * will. What customers send only leaves the app when the AI is to answer it.
 */
export async function answeringAi({ organizationId, message }) {
  if (message.conversation.mode !== CONVERSATION_MODE.AI) return null;
  const [config, switches, agent] = await Promise.all([
    getAiConfig({ organizationId }),
    getChannelSwitches({ organizationId, channel: message.channel }),
    prisma.aIAgent.findFirst({ where: { organizationId, isActive: true }, orderBy: { createdAt: "asc" } }),
  ]);
  if (!config.ready || !switches.ai || !agent) return null;
  if (await isSwitchedOff(organizationId, "ai")) return null;
  if (!(await hasCredits({ organizationId, config }))) return null;
  if (!config.modelFixed) await assertWithinPlan(organizationId, "monthlyMessages");
  return { config, agent };
}
