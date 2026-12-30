import { assertCredits, chargeAnswer, hasCredits } from "../billing/credits.js";
import { assertWithinPlan, isSwitchedOff } from "../plans/index.js";
import { CONVERSATION_MODE } from "../../lib/constants.js";
import { recordAudit } from "../../lib/audit.js";
import { ExternalServiceError, ForbiddenError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { describeNow } from "../../lib/timezone.js";
import { extractFlowResponse } from "../webhooks/normalize.js";
import { prisma } from "../../db/prisma.js";
import { getConversation, setConversationMode } from "../conversations/service.js";
import { listConversationMessages } from "../messages/service.js";
import { sendToConversation, withoutMessageLimit } from "../messages/outbound.js";
import { executeTool, getTool } from "../tools/registry.js";
import { chatCompletion } from "./provider.js";
import { prepareVoiceReply, SPOKEN_STYLE, wasRefused, willSpeak } from "./voice-reply.js";
import { isMedicalQuestion, MEDICAL_REPLY, MEDICAL_RULE } from "./medical.js";
import { env } from "../../config/env.js";
import { getChannelSwitches } from "../channels/index.js";
import { PROVIDER_MODE } from "../messages/outbound.js";
import { getAiConfig } from "../settings/index.js";
import { listActiveCategories } from "../integrations/index.js";
import { describeBookings, unavailableBookingTools } from "../bookings/settings.js";
import { knowledgeFor } from "../knowledge/index.js";
import { MAX_BUTTONS, normalizeChoices } from "../messages/outbound.js";

export const descriptor = Object.freeze({
  name: "ai",
  phase: 5,
  description: "Provider-neutral tool-using AI agent.",
});

const HISTORY_LIMIT = 12;
// Checking, booking and showing something takes several tool calls in a row.
const MAX_STEPS = 6;
// Well inside the time the queue gives a job, so nobody else starts it again.
const MAX_ANSWER_MS = 150_000;
const WRITE_NOW = "[Note from the system, not the customer] The tools are done. Write your reply to the customer now.";
const HANDOFF_REPLY = "I've passed this to our team. A person will reply to you here.";

/** Tools after which the customer has heard from us, or will. */
const endsTurn = (call) => !call.failed && ["send_whatsapp_message", "handoff_to_human"].includes(call.name);

/** Models write **bold**; WhatsApp uses single stars and Instagram has no bold. */
export const plainBold = (text, channel) =>
  String(text ?? "").replace(/\*\*(\S(?:.*?\S)?)\*\*/g, channel === "instagram" ? "$1" : "*$1*");

/** The organization's active agent, or null when the team turned AI off. */
export async function getActiveAgent({ organizationId }) {
  return prisma.aIAgent.findFirst({
    where: { organizationId, isActive: true },
    include: { tools: true },
    orderBy: { createdAt: "asc" },
  });
}

function renderTemplate(text, { organization, contact }) {
  return String(text ?? "")
    .replaceAll("{{organization}}", organization?.name ?? "our team")
    .replaceAll("{{contact.name}}", contact?.name ?? contact?.profileName ?? "there")
    .replaceAll("{{contact.phone}}", contact?.waId ?? "");
}

const GREETING =
  /^\s*(hi+|hello+|hey+|hai|helo|hola|salam|salaam|namaste|namaskaram|assalamu alaikum|good (morning|afternoon|evening)|start|menu|info)\W*$/i;

/**
 * Buttons configured on the agent, shown when a chat opens: the customer's
 * message is a bare greeting, or we have not answered them yet.
 */
export function openingChoicesFor({ agent, history, triggerText }) {
  const configured = normalizeChoices(agent.settings?.openingChoices).slice(0, MAX_BUTTONS);
  if (!configured.length) return [];
  const firstReply = !history.some((message) => message.direction !== "inbound");
  return firstReply || GREETING.test(triggerText ?? "") ? configured : [];
}

/** What the customer has been asking lately, used to pick knowledge to show. */
function recentCustomerWords(history) {
  return history
    .filter((message) => message.direction === "inbound")
    .slice(-3)
    .map((message) => message.text ?? "")
    .join(" ");
}

/** Agent prompt, the knowledge that fits this chat, today's date, then the safety rule. */
export async function buildSystemContent({ agent, organization, contact, conversation, history }) {
  const knowledge = await knowledgeFor({
    organizationId: organization?.id ?? agent.organizationId,
    channel: conversation?.channel ?? "whatsapp",
    query: recentCustomerWords(history),
  });
  const prompt = renderTemplate(
    agent.systemPrompt ??
      "You are a helpful messaging assistant. Keep replies short and hand off to a human when unsure.",
    { organization, contact },
  );
  const today = describeNow({ timezone: organization?.settings?.timezone });
  const bookable = agent.tools?.some((tool) => tool.isActive && tool.name === "check_availability")
    ? describeBookings(organization)
    : "";
  return [prompt, knowledge, bookable, today, MEDICAL_RULE].filter(Boolean).join("\n\n");
}

/** A stored message as the model reads it. */
export function contentOf(message) {
  const form = message.direction === "inbound" ? extractFlowResponse({ interactive: message.interactive }) : null;
  if (form) {
    const answers = Object.entries(form.data ?? {})
      .filter(([key]) => key !== "flow_token")
      .map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value) : value}`);
    return `[Form filled in] ${answers.join("; ")}`;
  }
  if (message.type === "location") {
    const { name, address, latitude, longitude } = message.location ?? {};
    return `[Location pin] ${[name, address, `${latitude}, ${longitude}`].filter(Boolean).join(", ")}`;
  }
  if (message.type !== "audio" || message.direction !== "inbound") {
    return message.text ?? `[${message.type} message]`;
  }
  return message.text
    ? `[Voice message, written down for you] ${message.text}`
    : "[Voice message that could not be heard. Ask them kindly to type it.]";
}

function toProviderMessages(messages) {
  return messages.map((message) => {
    if (message.role === "assistant" && message.toolCalls?.length) {
      return {
        role: "assistant",
        content: message.content || null,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
          ...(call.extraContent ? { extra_content: call.extraContent } : {}),
        })),
      };
    }

    if (message.role === "tool") {
      return {
        role: "tool",
        tool_call_id: message.toolCallId,
        name: message.name,
        content: message.content,
      };
    }

    return { role: message.role, content: message.content };
  });
}

/** Hand a medical question to a person without showing it to the model. */
export async function handOffMedical({
  organizationId,
  conversation,
  contact,
  agent = null,
  replyKey = null,
  silent = false,
}) {
  await executeTool({
    name: "handoff_to_human",
    args: { reason: "Medical question" },
    context: {
      organizationId,
      conversationId: conversation.id,
      contactId: conversation.contactId,
      actor: "ai",
    },
    permissions: ["write"],
  });
  // The owner switched automatic answers off, so only flag it for the team.
  if (silent) return { skipped: "medical-handoff", handedOff: true };
  const { message } = await sendToConversation({
    organizationId,
    conversation,
    contact,
    text: MEDICAL_REPLY,
    idempotencyKey: replyKey,
    essential: true,
  });
  await recordAudit({
    organizationId,
    actorType: "ai",
    action: "ai.reply",
    entityType: "Conversation",
    entityId: conversation.id,
    metadata: { agent: agent?.name ?? null, medicalHandoff: true, replied: true },
  });
  return { replied: true, text: MEDICAL_REPLY, toolCalls: [], messageId: message.id };
}

/** No credits left: a person takes over, and the customer hears that. */
async function handOffWithoutCredits({ organizationId, conversation, contact, agent, replyKey }) {
  await setConversationMode({
    organizationId,
    conversationId: conversation.id,
    mode: CONVERSATION_MODE.HUMAN,
  });
  const { message } = await sendToConversation({
    organizationId,
    conversation,
    contact,
    text: HANDOFF_REPLY,
    idempotencyKey: replyKey,
    essential: true,
  });
  await recordAudit({
    organizationId,
    actorType: "ai",
    action: "ai.no_credits",
    entityType: "Conversation",
    entityId: conversation.id,
    metadata: { agent: agent.name, handedOff: true },
  });
  return { skipped: "no-credits", handedOff: true, messageId: message.id };
}

async function isSimulated(conversation) {
  if (!conversation.phoneNumberId) return false;
  const number = await prisma.whatsAppPhoneNumber.findUnique({
    where: { id: conversation.phoneNumberId },
    select: { providerMode: true },
  });
  return number?.providerMode === PROVIDER_MODE.SIMULATOR;
}

/**
 * Answer one inbound message with the organization's AI agent.
 *
 * The agent loop is bounded (MAX_STEPS) and every capability it uses is a
 * registered tool. If anything fails we hand the conversation to a human rather
 * than leaving the customer without a reply.
 */
export async function runAgentForConversation(args) {
  // On our key, credits decide how much the AI may answer. The message limit on
  // top of that would stop credits a business has paid for.
  const { modelFixed } = await getAiConfig({ organizationId: args.organizationId });
  return modelFixed ? withoutMessageLimit(() => answerConversation(args)) : answerConversation(args);
}

async function answerConversation({ organizationId, conversationId, triggerMessageId = null }) {
  const conversation = await getConversation({ organizationId, conversationId });
  if (!conversation) return { skipped: "conversation-not-found" };
  if (conversation.mode !== CONVERSATION_MODE.AI) return { skipped: "not-ai-mode" };

  const [agent, switches] = await Promise.all([
    getActiveAgent({ organizationId }),
    getChannelSwitches({ organizationId, channel: conversation.channel }),
  ]);
  const off = (await isSwitchedOff(organizationId, "ai"))
    ? "switched-off-by-operator"
    : !switches.ai
      ? "ai-off-for-channel"
      : !agent
        ? "no-active-agent"
        : null;

  const replyKey = triggerMessageId ? `ai:${triggerMessageId}` : null;
  if (replyKey) {
    const answered = await prisma.message.findUnique({
      where: { organizationId_idempotencyKey: { organizationId, idempotencyKey: replyKey } },
    });
    if (answered) return { skipped: "already-answered" };
  }

  const [contact, organization, history, aiConfig, activeCategories] = await Promise.all([
    prisma.contact.findFirst({ where: { id: conversation.contactId, organizationId } }),
    prisma.organization.findUnique({ where: { id: organizationId } }),
    listConversationMessages({ organizationId, conversationId, take: HISTORY_LIMIT }),
    getAiConfig({ organizationId }),
    listActiveCategories({ organizationId }),
  ]);

  // What the customer has said since our last message, plus the trigger itself.
  const lastReply = history.findLastIndex((message) => message.direction !== "inbound");
  const unanswered = history.filter(
    (message, index) =>
      message.direction === "inbound" && (index > lastReply || message.id === triggerMessageId),
  );
  if (unanswered.some((message) => isMedicalQuestion(message.text))) {
    return handOffMedical({
      organizationId,
      conversation,
      contact,
      agent,
      replyKey,
      silent: Boolean(off),
    });
  }
  if (off) return { skipped: off };
  // The built-in stand-in is for trying things out; a customer must never see it.
  if (!aiConfig.ready && env.isProduction && !(await isSimulated(conversation))) {
    return { skipped: "ai-not-configured" };
  }
  // Don't pay for an answer the plan will not let us send.
  if (!aiConfig.modelFixed) await assertWithinPlan(organizationId, "monthlyMessages");
  if (!(await hasCredits({ organizationId, config: aiConfig }))) {
    return handOffWithoutCredits({ organizationId, conversation, contact, agent, replyKey });
  }

  const categoryToolPrefix = { crm_: "crm", ecommerce_: "ecommerce" };
  const notSetUp = unavailableBookingTools(organization, conversation.channel);
  const enabledTools = agent.tools.filter((tool) => {
    if (!tool.isActive || !getTool(tool.name) || notSetUp.has(tool.name)) return false;
    for (const [prefix, category] of Object.entries(categoryToolPrefix)) {
      if (tool.name.startsWith(prefix)) return activeCategories.has(category);
    }
    return true;
  });
  // Handing off must always be possible, whatever tools the agent was given.
  if (!enabledTools.some((tool) => tool.name === "handoff_to_human")) {
    enabledTools.push(getTool("handoff_to_human"));
  }
  // Tap-to-answer buttons are harmless and make replies easier to act on.
  if (!enabledTools.some((tool) => tool.name === "offer_choices")) {
    enabledTools.push(getTool("offer_choices"));
  }
  const permissions = new Set(enabledTools.map((tool) => tool.permission || "read"));
  const toolDefinitions = enabledTools.map((tool) => ({
    name: tool.name,
    // From the code, not the saved copy, which is only refreshed by the tools page.
    description: getTool(tool.name).description,
    inputSchema: getTool(tool.name).inputSchema,
    permission: tool.permission,
  }));

  const trigger = unanswered.at(-1);
  const spoken =
    willSpeak({ conversation, trigger, switches, config: aiConfig }) &&
    !(await isSwitchedOff(organizationId, "voice"));
  const instructions = await buildSystemContent({ agent, organization, contact, conversation, history });
  const messages = [
    { role: "system", content: spoken ? `${instructions}\n\n${SPOKEN_STYLE}` : instructions },
    ...history.map((message) => ({
      role: message.direction === "inbound" ? "user" : "assistant",
      content: contentOf(message),
    })),
  ];

  if (messages.length === 1) return { skipped: "empty-history" };

  const context = {
    organizationId,
    conversationId,
    contactId: conversation.id ? conversation.contactId : null,
    phoneNumberId: conversation.phoneNumberId,
    actor: "ai",
    replyKey,
  };

  // Permission levels are shared by many tools, so also require the exact name.
  const offered = new Set(enabledTools.map((tool) => tool.name));
  const toolCalls = [];
  let finalText = "";
  let choices = [];
  let nudged = false;
  const giveUpAt = Date.now() + MAX_ANSWER_MS;

  // Asking again for a blank reply gets a turn of its own.
  for (let step = 0; step < MAX_STEPS + (nudged ? 1 : 0); step += 1) {
    if (Date.now() > giveUpAt) throw new ExternalServiceError("The AI took too long to answer");
    const completion = await chatCompletion({
      messages: toProviderMessages(messages),
      tools: toolDefinitions,
      // The last turn must be words, or the customer would hear nothing.
      toolChoice: nudged || step >= MAX_STEPS - 1 ? "none" : "auto",
      model: agent.model,
      temperature: agent.temperature ?? undefined,
      maxTokens: agent.maxTokens ?? undefined,
      config: aiConfig,
    });

    if (!completion.toolCalls?.length) {
      finalText = completion.text ?? "";
      // Small models sometimes go blank after a tool. Ask once more.
      if (finalText || nudged || !toolCalls.length || toolCalls.some(endsTurn)) break;
      nudged = true;
      logger.warn("AI wrote a blank reply; asking again", { conversationId, finishReason: completion.finishReason });
      messages.push({ role: "user", content: WRITE_NOW });
      continue;
    }

    messages.push({ role: "assistant", content: completion.text ?? "", toolCalls: completion.toolCalls });

    for (const call of completion.toolCalls) {
      let result;
      let failed = false;

      try {
        if (!offered.has(call.name)) throw new ForbiddenError(`Tool "${call.name}" is not enabled`);
        result = await executeTool({
          name: call.name,
          args: call.arguments ?? {},
          context,
          permissions,
        });
      } catch (error) {
        failed = true;
        result = { error: error.message };
        logger.warn("AI tool call failed", { tool: call.name, error: error.message });
      }

      toolCalls.push({ name: call.name, arguments: call.arguments, failed, result });
      if (call.name === "offer_choices" && !failed) choices = result.choices;

      messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify(result).slice(0, 4000),
      });
    }
  }

  const spokeByTool = toolCalls.some((call) => call.name === "send_whatsapp_message" && !call.failed);
  const handedOff = toolCalls.some((call) => call.name === "handoff_to_human" && !call.failed);
  // Caught by the caller, which puts a person on the chat.
  if (!finalText && toolCalls.length && !spokeByTool && !handedOff) {
    throw new Error("The AI used its tools but wrote no answer");
  }

  // Never leave someone wondering whether they were heard.
  if (!finalText && handedOff && !spokeByTool) finalText = HANDOFF_REPLY;

  finalText = plainBold(finalText, conversation.channel);

  // Buttons the AI asked for need a written message. Speaking takes a while, so
  // it happens before the check below.
  const voice =
    spoken && finalText && !choices.length
      ? await prepareVoiceReply({ organizationId, conversation, text: finalText, config: aiConfig })
      : null;

  // A human may have taken over while the agent was thinking. When the agent
  // handed off itself, the customer still needs to hear that it did.
  const fresh = await getConversation({ organizationId, conversationId });
  const maySend = fresh?.mode === CONVERSATION_MODE.AI || handedOff;

  let sentMessage = null;
  if (finalText && maySend) {
    const reply = {
      organizationId,
      conversation,
      contact,
      text: finalText,
      // A hand-off ends the chat with the AI, so offer no further options.
      choices: handedOff
        ? []
        : choices.length
          ? choices
          : toolCalls.length && !GREETING.test(trigger?.text ?? "")
            ? [] // The reply is about something specific by now.
            : openingChoicesFor({ agent, history, triggerText: trigger?.text }),
      idempotencyKey: replyKey,
    };
    if (voice?.media) {
      try {
        ({ message: sentMessage } = await sendToConversation({ ...reply, type: "audio", media: voice.media }));
      } catch (error) {
        if (!wasRefused(error)) throw error;
        voice.problem = error.message;
        // The refused recording already used the first key.
        reply.idempotencyKey = replyKey ? `${replyKey}:text` : null;
      }
    }
    if (!sentMessage) ({ message: sentMessage } = await sendToConversation(reply));
  }
  // The customer has their answer, so a problem here must not reach them.
  if (sentMessage || spokeByTool) {
    await chargeAnswer({
      organizationId,
      config: aiConfig,
      key: triggerMessageId ? `answer:${triggerMessageId}` : null,
    }).catch((error) => logger.error("Could not charge an AI credit", { conversationId, error: error.message }));
  }

  await recordAudit({
    organizationId,
    actorType: "ai",
    action: "ai.reply",
    entityType: "Conversation",
    entityId: conversationId,
    metadata: {
      agent: agent.name,
      provider: agent.provider,
      model: (!aiConfig.modelFixed && agent.model) || aiConfig.model,
      triggerMessageId,
      replied: Boolean(sentMessage),
      spoken: sentMessage?.type === "audio",
      ...(voice?.problem ? { voiceProblem: voice.problem } : {}),
      text: finalText || null,
      toolCalls,
    },
  });

  return {
    replied: Boolean(sentMessage),
    text: finalText || null,
    toolCalls,
    messageId: sentMessage?.id ?? null,
  };
}

/** The customer should know a person will answer, even when the AI broke. */
async function tellFailed({ organizationId, conversationId, messageId }) {
  try {
    const conversation = await getConversation({ organizationId, conversationId });
    if (!conversation) return;
    const contact = await prisma.contact.findFirst({ where: { id: conversation.contactId, organizationId } });
    await sendToConversation({
      organizationId,
      conversation,
      contact,
      text: HANDOFF_REPLY,
      idempotencyKey: messageId ? `ai:${messageId}` : null,
    });
  } catch (error) {
    logger.warn("Could not tell the customer about the hand-off", { conversationId, error: error?.message });
  }
}

/**
 * Entry point used by workers: answer, but never let an AI failure leave the
 * customer hanging.
 */
export async function handleInboundWithAgent({ organizationId, conversationId, messageId = null }) {
  try {
    return await runAgentForConversation({ organizationId, conversationId, triggerMessageId: messageId });
  } catch (error) {
    // Someone may have taken over while the AI was failing; do not talk over them.
    const before = await getConversation({ organizationId, conversationId }).catch(() => null);
    logger.error("AI agent failed; handing off to a human", {
      conversationId,
      error: error?.message,
    });

    await setConversationMode({
      organizationId,
      conversationId,
      mode: CONVERSATION_MODE.HUMAN,
    }).catch(() => null);

    await recordAudit({
      organizationId,
      actorType: "ai",
      action: "ai.failed",
      entityType: "Conversation",
      entityId: conversationId,
      metadata: { error: error?.message, handedOff: true },
    });

    if (before?.mode === CONVERSATION_MODE.AI) await tellFailed({ organizationId, conversationId, messageId });
    return { skipped: "error", error: error?.message, handedOff: true };
  }
}

/** Preview an agent reply without sending it (used by the Agents page). */
export async function previewAgentReply({ organizationId, agentId, conversationId }) {
  const agent = await prisma.aIAgent.findFirst({
    where: { id: agentId, organizationId },
    include: { tools: true },
  });
  if (!agent) return null;

  const conversation = await getConversation({ organizationId, conversationId });
  const organization = await prisma.organization.findUnique({ where: { id: organizationId } });
  const history = conversation
    ? await listConversationMessages({ organizationId, conversationId, take: HISTORY_LIMIT })
    : [];

  const config = await getAiConfig({ organizationId });
  await assertCredits({ organizationId, config });
  const completion = await chatCompletion({
    // Someone is watching.
    retrySlow: false,
    messages: [
      {
        role: "system",
        content: await buildSystemContent({
          agent,
          organization,
          contact: null,
          conversation,
          history,
        }),
      },
      ...history.map((message) => ({
        role: message.direction === "inbound" ? "user" : "assistant",
        content: contentOf(message),
      })),
    ],
    tools: [],
    model: agent.model,
    config,
  });
  await chargeAnswer({ organizationId, config });

  return { text: completion.text, provider: completion.provider, steps: history.length };
}
