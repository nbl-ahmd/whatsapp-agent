import { CHANNEL, EVENT_TYPE } from "../../lib/constants.js";
import { logger } from "../../lib/logger.js";
import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { getChannelSwitches } from "../channels/index.js";
import { getConversation } from "../conversations/service.js";
import { executeAction, organizationName, renderTemplate } from "./actions.js";
import { evaluateConditions } from "./conditions.js";

/**
 * Automation engine.
 *
 * The engine only ever sees normalized internal events (never Meta payloads),
 * and each run is persisted with the condition results and action results so an
 * operator can explain afterwards why something did or did not happen.
 */

async function buildContext({ organizationId, event }) {
  const [conversation, contact, orgName] = await Promise.all([
    event.conversationId
      ? getConversation({ organizationId, conversationId: event.conversationId })
      : null,
    event.contactId
      ? prisma.contact.findFirst({ where: { id: event.contactId, organizationId } })
      : null,
    organizationName(organizationId),
  ]);

  return { organizationId, event, conversation, contact, organizationName: orgName, handoff: false };
}

/** The channel an event happened on, or null for events that have none. */
async function channelOf({ organizationId, event }) {
  if (event.comment) return CHANNEL.INSTAGRAM;
  if (!event.conversationId) return null;
  const conversation = await prisma.conversation.findFirst({
    where: { id: event.conversationId, organizationId },
    select: { channel: true },
  });
  return conversation?.channel ?? null;
}

async function switchedOff({ organizationId, event, channel }) {
  if (!channel) return false;
  const switches = await getChannelSwitches({ organizationId, channel });
  return event.type === EVENT_TYPE.COMMENT_RECEIVED ? !switches.comments : !switches.automations;
}

/**
 * Run every active workflow that listens for this event type.
 *
 * @param {object} params
 * @param {string} params.organizationId
 * @param {{ type: string, text?: string, conversationId?: string|null, contactId?: string|null, messageId?: string|null, variables?: object, tags?: string[], intent?: string|null }} params.event
 */
export async function runAutomationsForEvent({ organizationId, event }) {
  const channel = await channelOf({ organizationId, event });
  const automations = await prisma.automation.findMany({
    where: {
      organizationId,
      trigger: event.type,
      isActive: true,
      // A rule without a channel runs on all of them.
      ...(channel ? { OR: [{ channel: null }, { channel }] } : { channel: null }),
    },
    orderBy: { createdAt: "asc" },
  });

  if (automations.length === 0 || (await switchedOff({ organizationId, event, channel }))) return { ran: 0, handoff: false, messaged: false, runs: [] };

  const context = await buildContext({ organizationId, event });
  const runs = [];
  const messagingActions = ["send_message", "send_template", "ai_agent"];

  for (const automation of automations) {
    // One run per automation and message, however often the event is delivered.
    const dedupeKey = event.messageId ? `${automation.id}:${event.messageId}:${event.type}` : null;
    let run;
    try {
      run = await prisma.automationRun.create({
        data: {
          organizationId,
          automationId: automation.id,
          conversationId: event.conversationId ?? null,
          contactId: event.contactId ?? null,
          eventType: event.type,
          status: "running",
          dedupeKey,
          triggerPayload: event,
          startedAt: new Date(),
        },
      });
    } catch (error) {
      if (!dedupeKey || !isUniqueConstraintError(error)) throw error;
      run = await prisma.automationRun.findUnique({ where: { dedupeKey } });
      if (run.status !== "running") {
        for (const done of run.result?.actions ?? []) {
          if (done.ok && done.type === "handoff_human") context.handoff = true;
          if (done.ok && messagingActions.includes(done.type)) context.messaged = true;
        }
        runs.push({ automationId: automation.id, status: run.status });
        continue;
      }
    }

    const conditions = Array.isArray(automation.conditions) ? automation.conditions : [];
    const evaluation = evaluateConditions(conditions, {
      text: event.text,
      variables: context.conversation?.variables ?? {},
      tags: context.contact?.tags ?? [],
      intent: event.intent ?? null,
    });

    if (!evaluation.passed) {
      const skipped = await prisma.automationRun.update({
        where: { id: run.id },
        data: {
          status: "skipped",
          result: { conditions: evaluation.results },
          finishedAt: new Date(),
        },
      });
      runs.push({ automationId: automation.id, status: skipped.status });
      continue;
    }

    const actionResults = [];
    let failed = false;

    for (const [index, action] of (Array.isArray(automation.actions) ? automation.actions : []).entries()) {
      context.actionKey = dedupeKey ? `auto:${dedupeKey}:${index}` : null;
      try {
        const result = await executeAction(action, context);
        actionResults.push(result);
        if (result.ok && messagingActions.includes(action.type)) context.messaged = true;
        if (!result.ok) {
          logger.warn("Automation action did not succeed", {
            automationId: automation.id,
            type: action.type,
            error: result.error,
          });
        }
      } catch (error) {
        failed = true;
        actionResults.push({ type: action.type, ok: false, error: error.message });
        logger.error("Automation action threw", {
          automationId: automation.id,
          type: action.type,
          error: error.message,
        });
        break;
      }
    }

    const finished = await prisma.automationRun.update({
      where: { id: run.id },
      data: {
        status: failed ? "failed" : "success",
        result: { conditions: evaluation.results, actions: actionResults },
        error: failed ? actionResults.at(-1)?.error ?? "action failed" : null,
        finishedAt: new Date(),
      },
    });

    runs.push({ automationId: automation.id, status: finished.status });
  }

  return { ran: runs.length, handoff: Boolean(context.handoff), messaged: Boolean(context.messaged), runs };
}

const textOf = (action, context) => {
  if (action.text) return renderTemplate(action.text, context);
  return action.name ?? action.tag ?? action.url ?? action.note ?? null;
};

/**
 * Dry run for the Automations page: which conditions match the latest message of
 * a chat, and what would happen. Nothing is sent, changed or recorded, because
 * the chat belongs to a real customer.
 */
export async function testAutomation({ organizationId, automationId, conversationId = null, text = null }) {
  const automation = await prisma.automation.findFirst({
    where: { id: automationId, organizationId },
  });
  if (!automation) return null;

  const conversation = conversationId
    ? await getConversation({ organizationId, conversationId })
    : null;
  const contact = conversation
    ? await prisma.contact.findFirst({ where: { id: conversation.contactId, organizationId } })
    : null;
  const latest = conversation
    ? await prisma.message.findFirst({
        where: { organizationId, conversationId: conversation.id, direction: "inbound" },
        orderBy: { timestamp: "desc" },
      })
    : null;
  const message = text ?? latest?.text ?? "";

  const evaluation = evaluateConditions(
    Array.isArray(automation.conditions) ? automation.conditions : [],
    { text: message, variables: conversation?.variables ?? {}, tags: contact?.tags ?? [], intent: null },
  );
  const context = {
    organizationId,
    event: { type: automation.trigger, text: message },
    conversation,
    contact,
    organizationName: await organizationName(organizationId),
  };

  return {
    dryRun: true,
    text: message,
    matched: evaluation.passed,
    conditions: evaluation.results.map(({ condition, passed, detail }) => ({
      type: condition.type,
      label: condition.label ?? detail,
      passed,
    })),
    actions: (Array.isArray(automation.actions) ? automation.actions : []).map((action) => ({
      type: action.type,
      detail: textOf(action, context),
    })),
  };
}
