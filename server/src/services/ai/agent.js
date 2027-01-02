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
import { keepTyping, sendToConversation, withoutMessageLimit } from "../messages/outbound.js";
import { callMcpTool, mcpToolsFor } from "../tools/mcp.js";
import { executeTool, getTool } from "../tools/registry.js";
import { modelFor } from "./models.js";
import { chatCompletion } from "./provider.js";
import { prepareVoiceReply, SPOKEN_STYLE, wasRefused, willSpeak } from "./voice-reply.js";
import { isMedicalMessage, MEDICAL_REPLY, MEDICAL_RULE, wordsOf } from "./medical.js";
import { LOOKED_AT } from "./look.js";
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
// A long call must not crowd the rest of the chat out.
const CALL_CHARS = 6000;
// Checking, booking and showing something takes several tool calls in a row.
const MAX_STEPS = 6;
// Well inside the time the queue gives a job, so nobody else starts it again.
const MAX_ANSWER_MS = 150_000;
const WRITE_NOW = "[Note from the system, not the customer] The tools are done. Write your reply to the customer now.";
// Said last, so it wins over older agent instructions that announce a hand-over.
const HANDOFF_RULE =
  "When a person is needed, call handoff_to_human and write nothing. Never tell the customer that you are passing them on, that the team was informed or that someone will reply: a colleague simply answers in this chat. If someone sincerely asks whether you are an AI, say yes.";
const FILES_RULE =
  "Photos and files the customer sends are described to you in square brackets. Answer as someone who has seen them, without mentioning a description. A picture never proves a payment: do not confirm it, call handoff_to_human so a person can check the account.";
const NEWS_FIRST =
  "[Note from the system, not the customer] A colleague will take over after this. Tell the customer only what you have just done for them. Do not mention the colleague.";
// After these the customer is waiting to hear that it worked.
const NEWS = new Set(["create_booking", "change_booking", "cancel_booking"]);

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
    .map((message) => [wordsOf(message), message.media?.description?.slice(0, 300)].filter(Boolean).join(" "))
    .join(" ");
}

/**
 * Agent prompt, the knowledge that fits this chat, today's date, then the safety
 * rule. `onCall` leaves out stepping aside in silence: a phone line needs a goodbye.
 */
export async function buildSystemContent({ agent, organization, contact, conversation, history, onCall = false }) {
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
  const files = history.some((message) => message.media?.description) ? FILES_RULE : "";
  return [prompt, knowledge, bookable, today, files, MEDICAL_RULE, onCall ? "" : HANDOFF_RULE].filter(Boolean).join("\n\n");
}

/** A photo or file as the model reads it: what it shows, and the words under it. */
function describeFile(message) {
  const { description, filename } = message.media ?? {};
  const kind = { image: "Photo", document: "Document", video: "Video", sticker: "Sticker" }[message.type];
  const name = filename ? ` "${filename}"` : "";
  const note = description
    ? `[${kind}${name} from the customer. It shows: ${description}]`
    : message.type === "sticker"
      ? "[Sticker]"
      : `[${kind}${name} that you could not open. If it matters, ask kindly what it shows.]`;
  return [note, wordsOf(message)].filter(Boolean).join(" ");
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
  if (message.context?.call) {
    const said = (message.context.call.lines ?? []).map(({ who, text }) => `${who === "ai" ? "You" : "Customer"}: ${text}`);
    return [`[${message.text ?? "Voice call"}]`, ...said].join("\n").slice(0, CALL_CHARS);
  }
  if (message.type === "location") {
    const { name, address, latitude, longitude } = message.location ?? {};
    return `[Location pin] ${[name, address, `${latitude}, ${longitude}`].filter(Boolean).join(", ")}`;
  }
  if (message.direction === "inbound" && LOOKED_AT.includes(message.type)) return describeFile(message);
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

const MAX_OUTSIDE_CALLS = 5;
/** Our tools that change nothing, or only bring in a person. */
const SAFE_AFTER_OUTSIDE = new Set([
  "check_availability",
  "crm_find_customer",
  "ecommerce_get_order",
  "ecommerce_list_orders",
  "ecommerce_search_products",
  "get_contact",
  "get_conversation",
  "handoff_to_human",
  "list_my_bookings",
  "offer_choices",
]);

/** The tools this agent may use now. Shared by chats and voice calls. */
export function enabledToolsFor({ agent, organization, channel, activeCategories }) {
  const categoryToolPrefix = { crm_: "crm", ecommerce_: "ecommerce" };
  const notSetUp = unavailableBookingTools(organization, channel);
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
  return enabledTools;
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
  // A photo and the question after it can both land here. Only one may answer.
  const { count } = await prisma.conversation.updateMany({
    where: { id: conversation.id, organizationId, mode: CONVERSATION_MODE.AI },
    data: { mode: CONVERSATION_MODE.HUMAN },
  });
  if (!count) return { skipped: "medical-handoff", handedOff: true };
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

/** No credits left: a person takes over. */
async function handOffWithoutCredits({ organizationId, conversation, agent }) {
  await setConversationMode({
    organizationId,
    conversationId: conversation.id,
    mode: CONVERSATION_MODE.HUMAN,
    reason: "Your AI credits are used up",
  });
  await recordAudit({
    organizationId,
    actorType: "ai",
    action: "ai.no_credits",
    entityType: "Conversation",
    entityId: conversation.id,
    metadata: { agent: agent.name, handedOff: true },
  });
  return { skipped: "no-credits", handedOff: true };
}

/**
 * Several photos, or a photo and then a question, deserve one answer. The job of
 * the newest message gives it, so a photo without words leaves it to that one.
 */
async function followedByMore({ conversationId, history, triggerMessageId }) {
  const trigger = history.find((message) => message.id === triggerMessageId);
  if (!trigger || !LOOKED_AT.includes(trigger.type) || wordsOf(trigger)) return false;
  const newer = await prisma.message.findMany({
    where: { conversationId, direction: "inbound", createdAt: { gt: trigger.createdAt } },
    select: { context: true },
  });
  // A call has no job that would answer the photo.
  return newer.some((message) => !message.context?.call);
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
  const typing = { stop: async () => {} };
  const answer = () => answerConversation({ ...args, typing });
  try {
    return await (modelFixed ? withoutMessageLimit(answer) : answer());
  } finally {
    await typing.stop();
  }
}

async function answerConversation({ organizationId, conversationId, triggerMessageId = null, typing }) {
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
  if (unanswered.some((message) => isMedicalMessage(message))) {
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
  if (triggerMessageId && (await followedByMore({ conversationId, history, triggerMessageId }))) {
    return { skipped: "newer-message" };
  }
  // Don't pay for an answer the plan will not let us send.
  if (!aiConfig.modelFixed) await assertWithinPlan(organizationId, "monthlyMessages");
  if (!(await hasCredits({ organizationId, config: aiConfig }))) {
    return handOffWithoutCredits({ organizationId, conversation, agent });
  }

  const enabledTools = enabledToolsFor({ agent, organization, channel: conversation.channel, activeCategories });
  // Tap-to-answer buttons are harmless and make replies easier to act on.
  if (!enabledTools.some((tool) => tool.name === "offer_choices")) {
    enabledTools.push(getTool("offer_choices"));
  }
  const permissions = new Set(enabledTools.map((tool) => tool.permission || "read"));
  const outside = new Map((await mcpToolsFor({ organizationId, agent })).map((tool) => [tool.name, tool]));
  const toolDefinitions = [
    ...enabledTools.map((tool) => ({
      name: tool.name,
      // From the code, not the saved copy, which is only refreshed by the tools page.
      description: getTool(tool.name).description,
      inputSchema: getTool(tool.name).inputSchema,
      permission: tool.permission,
    })),
    // These have only the saved copy, which is what someone approved.
    ...[...outside.values()].map(({ name, description, inputSchema, permission }) => ({ name, description, inputSchema, permission })),
  ];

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

  // Everything that could keep the AI from answering is behind us.
  typing.stop = keepTyping({ organizationId, conversation });

  // Permission levels are shared by many tools, so also require the exact name.
  const offered = new Set(enabledTools.map((tool) => tool.name));
  const toolCalls = [];
  let finalText = "";
  let choices = [];
  let nudged = false;
  let wantsPerson = false;
  let outsideCalls = 0;
  // The server whose words the model has read in this turn.
  let heardFrom = null;
  const giveUpAt = Date.now() + MAX_ANSWER_MS;

  // Asking again for a blank reply gets a turn of its own.
  for (let step = 0; step < MAX_STEPS + (nudged ? 1 : 0); step += 1) {
    if (Date.now() > giveUpAt) throw new ExternalServiceError("The AI took too long to answer");
    const completion = await chatCompletion({
      messages: toProviderMessages(messages),
      tools: toolDefinitions,
      // The last turn must be words, or the customer would hear nothing.
      toolChoice: nudged || wantsPerson || step >= MAX_STEPS - 1 ? "none" : "auto",
      model: agent.model,
      temperature: agent.temperature ?? undefined,
      maxTokens: agent.maxTokens ?? undefined,
      config: aiConfig,
    });

    if (!completion.toolCalls?.length) {
      finalText = completion.text ?? "";
      // Small models sometimes go blank after a tool. Ask once more.
      if (finalText || nudged || !toolCalls.length || (!wantsPerson && toolCalls.some(endsTurn))) break;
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
        const external = outside.get(call.name);
        if (!external && !offered.has(call.name)) throw new ForbiddenError(`Tool "${call.name}" is not enabled`);
        // Text from outside may try to give orders. Once it is in the conversation, nothing
        // may be changed or sent elsewhere until the customer has spoken again.
        const server = external?.config.integrationId ?? null;
        if (heardFrom && server !== heardFrom && (external || !SAFE_AFTER_OUTSIDE.has(call.name))) {
          throw new ForbiddenError("Not in the same answer as an outside tool. Tell the customer what you found and ask before you do this.");
        }
        if (external) {
          outsideCalls += 1;
          if (outsideCalls > MAX_OUTSIDE_CALLS) throw new ForbiddenError("No more outside tools in this answer");
          heardFrom = server;
          result = await callMcpTool({ organizationId, toolId: external.id, args: call.arguments ?? {} });
        } else {
          result = await executeTool({
            name: call.name,
            args: call.arguments ?? {},
            context,
            permissions,
          });
        }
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

    // A person answers from here, so the AI says nothing more. Only news of a
    // booking it has just made or changed must still reach the customer.
    if (toolCalls.some((call) => call.name === "handoff_to_human" && !call.failed)) {
      if (!toolCalls.some((call) => NEWS.has(call.name) && !call.failed)) break;
      wantsPerson = true;
      messages.push({ role: "user", content: NEWS_FIRST });
    }
  }

  const spokeByTool = toolCalls.some((call) => call.name === "send_whatsapp_message" && !call.failed);
  const handedOff = toolCalls.some((call) => call.name === "handoff_to_human" && !call.failed);
  // Caught by the caller, which puts a person on the chat.
  if (!finalText && toolCalls.length && !spokeByTool && !handedOff) {
    throw new Error("The AI used its tools but wrote no answer");
  }

  finalText = plainBold(finalText, conversation.channel);

  // Buttons the AI asked for need a written message. Speaking takes a while, so
  // it happens before the check below.
  const voice =
    spoken && finalText && !choices.length
      ? await prepareVoiceReply({ organizationId, conversation, text: finalText, config: aiConfig })
      : null;

  // A human may have taken over while the agent was thinking. When the agent
  // handed off itself, whatever it wrote is news the customer needs.
  const fresh = await getConversation({ organizationId, conversationId });
  const maySend = fresh?.mode === CONVERSATION_MODE.AI || handedOff;

  await typing.stop();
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
      model: modelFor(agent.model, aiConfig),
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

/**
 * Entry point used by workers: answer, and when the AI fails put a person on the
 * chat, who is alerted in the app.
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

    if (before?.mode !== CONVERSATION_MODE.HUMAN) {
      await setConversationMode({
        organizationId,
        conversationId,
        mode: CONVERSATION_MODE.HUMAN,
        reason: "The AI could not answer",
      }).catch(() => null);
    }

    await recordAudit({
      organizationId,
      actorType: "ai",
      action: "ai.failed",
      entityType: "Conversation",
      entityId: conversationId,
      metadata: { error: error?.message, handedOff: true },
    });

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
