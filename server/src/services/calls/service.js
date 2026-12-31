import { CONVERSATION_MODE, MESSAGE_TYPE } from "../../lib/constants.js";
import { recordAudit } from "../../lib/audit.js";
import { NotFoundError, ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { prisma } from "../../db/prisma.js";
import { getActiveAgent, handOffMedical } from "../ai/agent.js";
import { hasCredits } from "../billing/credits.js";
import { getChannelSwitches } from "../channels/index.js";
import { upsertContact } from "../contacts/service.js";
import {
  findOrCreateConversation,
  getConversation,
  recordConversationActivity,
  setConversationMode,
} from "../conversations/service.js";
import { PROVIDER_MODE, withoutMessageLimit } from "../messages/outbound.js";
import { persistInboundMessage } from "../messages/service.js";
import { assertWithinPlan, isSwitchedOff } from "../plans/index.js";
import { notifyAboutChat } from "../push/index.js";
import { getAiConfig, getMetaConfig } from "../settings/index.js";
import { executeTool } from "../tools/registry.js";
import { normalizeCall } from "../webhooks/normalize.js";
import { isBlockedNumber } from "../whatsapp/blocked.js";
import { resolveAccessToken, resolvePhoneNumberContext } from "../whatsapp/credentials.js";
import { sendCallAction } from "../whatsapp/service.js";
import { buildBrief, callTools, searchKnowledge } from "./brief.js";
import { callsAllowed, media, mediaConfigured } from "./media.js";

/**
 * Voice calls a customer starts.
 *
 * A call is kept as one message in the chat, found again by Meta's call id. Its
 * `context.call` holds the state and what was said. The media service knows only
 * that id; which business and customer it belongs to always comes from our row.
 *
 * state: ringing -> live -> ended, or ringing -> missed
 */

// Meta gives up 30 to 60 seconds after ringing starts.
const TOO_LATE_MS = 45_000;
const MAX_LINES = 600;
const MAX_LINE_CHARS = 2_000;

const isOver = (call) => call.state === "ended" || call.state === "missed";

export async function handleCallWebhook({ phoneNumber, call, contacts }) {
  const normalized = normalizeCall({
    organizationId: phoneNumber.organizationId,
    phoneNumberId: phoneNumber.phoneNumberId,
    call,
    contacts,
  });
  if (!normalized.externalCallId || !normalized.fromCustomer) return null;
  if (normalized.event === "started") return callStarted({ phoneNumber, normalized });
  if (normalized.event === "ended") return callEnded(normalized);
  return null;
}

async function callStarted({ phoneNumber, normalized }) {
  const { organizationId, externalCallId: callId } = normalized;
  if (!normalized.waId) {
    logger.warn("A call came without a phone number and was not answered", { callId });
    return null;
  }

  const contact = await upsertContact({
    organizationId,
    waId: normalized.waId,
    profileName: normalized.profileName,
    phone: normalized.waId,
  });
  const { conversation } = await findOrCreateConversation({
    organizationId,
    contactId: contact.id,
    phoneNumberId: phoneNumber.id,
  });
  // The call id is unique, so a repeated webhook stops here.
  const message = await persistInboundMessage({
    organizationId,
    contactId: contact.id,
    conversationId: conversation.id,
    phoneNumberId: phoneNumber.id,
    normalized: {
      type: MESSAGE_TYPE.UNKNOWN,
      externalMessageId: callId,
      text: "Voice call",
      context: { call: { state: "ringing", lines: [] } },
      timestamp: normalized.timestamp,
      raw: normalized.raw,
    },
  });
  if (!message) return null;

  await recordConversationActivity(conversation.id, {
    preview: "Voice call",
    at: normalized.timestamp,
    incrementUnread: true,
  });

  // Not awaited, so the webhook returns at once, and not queued: the caller is
  // hearing it ring, and the queue may be busy with slow AI jobs.
  void answer({ message, conversation, normalized }).catch((error) =>
    logger.error("Could not record what happened to a call", { callId, error: error?.message }),
  );
  return message;
}

/**
 * Why the AI must not take this call, or null; the same rules as in chat. `leave`
 * means do not even refuse it. `tell` puts a person on the chat and says why.
 */
async function reasonNotToAnswer({ conversation, normalized }) {
  const { organizationId } = conversation;
  const switches = await getChannelSwitches({ organizationId, channel: "whatsapp" });
  if (!switches.calls || !mediaConfigured() || !(await callsAllowed(organizationId))) return { reason: "calls-off", leave: true };
  if (Date.now() - normalized.timestamp.getTime() > TOO_LATE_MS) return { reason: "too-late", leave: true };
  if (conversation.mode !== CONVERSATION_MODE.AI) return { reason: "not-ai-mode" };
  if (!switches.ai) return { reason: "ai-off-for-channel" };
  // The operator's switches; a paused business has both off.
  const off = await Promise.all(["ai", "voice"].map((feature) => isSwitchedOff(organizationId, feature)));
  if (off.includes(true)) return { reason: "switched-off-by-operator" };
  if (!normalized.offer) return { reason: "no-offer" };

  // On our key credits decide, and on their own key the plan's message limit does.
  const config = await getAiConfig({ organizationId });
  if (!(await hasCredits({ organizationId, config }))) {
    return { reason: "no-credits", tell: "Missed call: your AI credits are used up" };
  }
  if (!config.modelFixed) {
    try {
      await assertWithinPlan(organizationId, "monthlyMessages");
    } catch {
      return { reason: "plan-limit", tell: "Missed call: your plan's message limit is reached" };
    }
  }
  return null;
}

/** Put a person on the chat, unless somebody took it or paused it already. */
async function needsPerson({ organizationId, conversationId }, reason) {
  const conversation = await getConversation({ organizationId, conversationId });
  if (conversation?.mode !== CONVERSATION_MODE.AI) return;
  await setConversationMode({ organizationId, conversationId, mode: CONVERSATION_MODE.HUMAN, reason });
}

/** The team hears about a call the AI did not take. */
async function tellTeam(message, { reason, tell }) {
  if (tell) return needsPerson(message, tell);
  if (reason !== "not-ai-mode") return;
  const { organizationId, conversationId, externalMessageId } = message;
  await notifyAboutChat({ organizationId, conversationId, kind: "call", key: externalMessageId });
}

async function answer({ message, conversation, normalized }) {
  const callId = message.externalMessageId;
  const { organizationId } = message;
  let preAccepted = false;
  try {
    const [refusal, agent] = await Promise.all([
      reasonNotToAnswer({ conversation, normalized }),
      getActiveAgent({ organizationId }),
    ]);
    const no = refusal ?? (agent ? null : { reason: "no-active-agent" });
    if (no) {
      await missed({ callId, reason: no.reason });
      await tellTeam(message, no);
      if (!no.leave) await signal({ message, action: "reject" });
      return;
    }

    const brief = await buildBrief({ agent, conversation, callMessageId: message.id });
    const { sdp } = await media.open({ callId, sdp: normalized.offer, brief });
    // Connecting first and accepting second keeps the caller's first words.
    await signal({ message, action: "pre_accept", sdp });
    preAccepted = true;
    const { connected } = await media.waitConnected(callId);
    if (!connected) logger.warn("Accepting a call that has not connected yet", { callId });

    const now = await updateCall(callId, (call) => (isOver(call) ? null : { state: "live", answeredAt: new Date().toISOString() }));
    if (isOver(now.context.call)) return void (await media.close(callId));
    // Meta refuses an accept whose SDP differs from the pre-accept.
    await signal({ message, action: "accept", sdp });
    await media.start(callId);
    await recordAudit({
      organizationId,
      actorType: "ai",
      action: "call.answered",
      entityType: "Conversation",
      entityId: conversation.id,
      metadata: { agent: agent.name },
    });
  } catch (error) {
    logger.error("Could not answer a call", { callId, error: error?.message });
    // Hanging up early also makes Meta refuse the answer, and then nothing is wrong.
    const hungUp = (await findCall(callId))?.context.call.endedByMeta;
    const closing = await Promise.allSettled([
      missed({ callId, reason: "error" }),
      media.close(callId),
      signal({ message, action: preAccepted ? "terminate" : "reject" }),
      hungUp ? null : needsPerson(message, "Missed call: the AI could not answer"),
    ]);
    for (const { reason } of closing) {
      if (reason) logger.warn("Tidying up a call failed", { callId, error: reason.message });
    }
  }
}

/** The one place that sends call actions to Meta. Practice numbers never reach it. */
async function signal({ message, action, sdp }) {
  const number = await resolvePhoneNumberContext(message.phoneNumberId);
  if (!number || number.organizationId !== message.organizationId) throw new NotFoundError("WhatsApp phone number not found");
  if (isBlockedNumber(number)) throw new ValidationError("This number is blocked on this server");
  if (number.providerMode === PROVIDER_MODE.SIMULATOR) return;
  const meta = await getMetaConfig({ organizationId: message.organizationId });
  await sendCallAction({
    phoneNumberId: number.phoneNumberId,
    accessToken: resolveAccessToken(number.whatsappAccount, meta.accessToken),
    baseUrl: meta.graphApiBaseUrl,
    version: meta.graphApiVersion,
    callId: message.externalMessageId,
    action,
    sdp,
    timeoutMs: 10_000,
  });
}

function findCall(callId) {
  return prisma.message
    .findUnique({ where: { externalMessageId: String(callId ?? "") } })
    .then((message) => (message?.context?.call ? message : null));
}

/** Change a call's record under a lock. `change` returns new fields, or null for none. */
async function updateCall(callId, change) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "Message" WHERE "externalMessageId" = ${callId} FOR UPDATE`;
    const message = await tx.message.findUniqueOrThrow({ where: { externalMessageId: callId } });
    const changes = change(message.context.call);
    if (!changes) return message;
    const call = { ...message.context.call, ...changes };
    return tx.message.update({ where: { id: message.id }, data: { context: { call }, text: titleFor(call) } });
  });
}

function titleFor({ state, seconds }) {
  if (state === "missed") return "Missed voice call";
  if (state !== "ended" || !seconds) return "Voice call";
  const minutes = Math.floor(seconds / 60);
  return `Voice call, ${[minutes ? `${minutes} min` : "", seconds % 60 ? `${seconds % 60} s` : ""].filter(Boolean).join(" ")}`;
}

/** Only a live call has someone on it; one never answered was missed. */
function overWith(call, details) {
  if (isOver(call)) return null;
  const seconds = call.answeredAt ? Math.max(1, Math.round((Date.now() - Date.parse(call.answeredAt)) / 1000)) : null;
  return { state: call.state === "live" ? "ended" : "missed", seconds, ...details };
}

async function missed({ callId, reason }) {
  const message = await updateCall(callId, (call) => (isOver(call) ? null : { state: "missed", reason }));
  await showInChatList(message);
}

const showInChatList = (message) =>
  recordConversationActivity(message.conversationId, { preview: message.text, at: message.timestamp });

/** Meta says the call is over, whoever hung up. */
async function callEnded({ externalCallId: callId, organizationId, durationSeconds, failed, error }) {
  const existing = await findCall(callId);
  if (!existing || existing.organizationId !== organizationId || existing.context.call.endedByMeta) return null;
  const message = await updateCall(callId, (call) => ({
    ...overWith(call, {}),
    endedByMeta: true,
    ...(durationSeconds && call.answeredAt ? { seconds: durationSeconds } : {}),
    ...(failed ? { problem: error?.message ?? "The call failed" } : {}),
  }));
  void media
    .close(callId)
    .catch((problem) => logger.warn("Could not close a finished call", { callId, error: problem.message }));
  await showInChatList(message);
  return message;
}

/** A person took the chat over, or paused it: stop the AI on the phone too. */
export async function endLiveCalls({ id: conversationId, organizationId }) {
  try {
    const live = await prisma.message.findMany({
      where: { organizationId, conversationId, context: { path: ["call", "state"], equals: "live" } },
      select: { externalMessageId: true },
    });
    await Promise.all(live.map((message) => media.close(message.externalMessageId)));
  } catch (error) {
    logger.error("Could not end a live call after a takeover", { conversationId, error: error?.message });
  }
}

// ---------------------------------------------------------------------------
// What the media service reports while a call is going on
// ---------------------------------------------------------------------------

/** @param {object} event `{ callId, type, ... }`; the caller has checked the shared secret. */
export async function handleCallEvent(event) {
  const message = await findCall(event?.callId);
  if (!message) throw new NotFoundError("Call not found");
  switch (event.type) {
    case "lines":
      return saveLines(message, event.lines);
    case "tool":
      return runTool(message, event);
    case "medical":
      return medical(message);
    case "ended":
      return mediaEnded(message, event.reason);
    default:
      throw new ValidationError("Unknown call event");
  }
}

async function saveLines(message, lines) {
  const clean = (Array.isArray(lines) ? lines : [])
    .filter((line) => typeof line?.text === "string" && line.text)
    .map(({ who, text }) => ({ who: who === "ai" ? "ai" : "customer", text: text.slice(0, MAX_LINE_CHARS) }));
  const [{ context }, conversation] = await Promise.all([
    updateCall(message.externalMessageId, (call) => ({ lines: [...call.lines, ...clean].slice(-MAX_LINES) })),
    getConversation({ organizationId: message.organizationId, conversationId: message.conversationId }),
  ]);
  // The AI's own hand-off also leaves AI mode, but it still has to say goodbye.
  return { stop: conversation?.mode !== CONVERSATION_MODE.AI && !context.call.handedOff };
}

async function runTool(message, { name, args }) {
  const { organizationId, conversationId, contactId, externalMessageId: callId } = message;
  if (message.context.call.state !== "live") return { error: "The call is over", endCall: true };
  if (name === "end_call") return { result: { ok: true }, endCall: true };

  const [conversation, agent, organization] = await Promise.all([
    getConversation({ organizationId, conversationId }),
    getActiveAgent({ organizationId }),
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId } }),
  ]);
  if (!agent || conversation?.mode !== CONVERSATION_MODE.AI) {
    return { error: "A person has taken over. Say goodbye.", endCall: true };
  }

  let result;
  try {
    if (name === "search_knowledge") {
      result = await searchKnowledge({ organizationId, query: String(args?.query ?? "") });
    } else {
      const tool = (await callTools({ agent, organization })).find((offered) => offered.name === name);
      if (!tool) throw new ValidationError(`Tool "${name}" is not available on this call`);
      const run = () =>
        executeTool({
          name,
          args: args ?? {},
          context: {
            organizationId,
            conversationId,
            contactId,
            phoneNumberId: message.phoneNumberId,
            actor: "ai",
            replyKey: `call:${callId}`,
          },
          permissions: [tool.permission || "read"],
        });
      const { modelFixed } = await getAiConfig({ organizationId });
      result = await (modelFixed ? withoutMessageLimit(run) : run());
    }
  } catch (error) {
    logger.warn("A tool failed during a call", { callId, tool: name, error: error?.message });
    result = { error: error?.isAppError ? error.message : "That did not work" };
  }

  await recordAudit({
    organizationId,
    actorType: "ai",
    action: "call.tool",
    entityType: "Conversation",
    entityId: conversationId,
    metadata: { tool: name, ok: !result?.error },
  });
  if (result?.error) return { error: result.error };
  const handedOff = name === "handoff_to_human";
  if (handedOff) await updateCall(callId, () => ({ handedOff: true }));
  return { result, endCall: handedOff };
}

/** Same rule as in chat: a person answers, and the customer gets the fixed reply in writing. */
async function medical(message) {
  const { organizationId, conversationId, externalMessageId: callId } = message;
  await updateCall(callId, () => ({ handedOff: true }));
  const [conversation, contact, agent] = await Promise.all([
    getConversation({ organizationId, conversationId }),
    prisma.contact.findFirst({ where: { id: message.contactId, organizationId } }),
    getActiveAgent({ organizationId }),
  ]);
  await handOffMedical({ organizationId, conversation, contact, agent, replyKey: `call:${callId}:medical` });
  return { handedOff: true };
}

const BROKE = new Set(["speech-model-lost", "connection-lost", "service-stopping"]);

/** Our side hung up. Meta keeps its side open until told. */
async function mediaEnded(message, reason) {
  const callId = message.externalMessageId;
  const { context } = await updateCall(callId, (call) => overWith(call, { reason: String(reason ?? "ended").slice(0, 40) }));
  if (!context.call.endedByMeta) {
    await signal({ message, action: "terminate" }).catch((error) =>
      logger.warn("Meta did not take the hang-up", { callId, error: error?.message }),
    );
  }
  // Cut off mid-sentence, so somebody should follow up.
  if (BROKE.has(reason) && context.call.answeredAt && !context.call.endedByMeta && !context.call.handedOff) {
    await needsPerson(message, "A call was cut off");
  }
  return { ended: true };
}
