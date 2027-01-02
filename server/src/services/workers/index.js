import { prisma } from "../../db/prisma.js";
import { CONVERSATION_MODE, EVENT_TYPE, QUEUE_TOPIC } from "../../lib/constants.js";
import { recordAudit } from "../../lib/audit.js";
import { logger } from "../../lib/logger.js";
import { queue } from "../../lib/queue.js";
import { handleInboundWithAgent, handOffMedical } from "../ai/agent.js";
import { isMedicalQuestion } from "../ai/medical.js";
import { runAutomationsForEvent } from "../automation/engine.js";
import {
  resumeCampaigns,
  sendToRecipient,
  startScheduledCampaign,
} from "../campaigns/service.js";
import { resumeReminders, sendReminder } from "../reminders/service.js";
import { publishPost, resumePosts } from "../instagram/posts.js";
import { hearVoiceMessage } from "../ai/voice.js";
import { lookAtRecent } from "../ai/look.js";
import { getConversation, setConversationMode } from "../conversations/service.js";
import { notifyAboutChat, pushAboutChat } from "../push/index.js";
import { saveAnswers, sendFormToCrm, applyAnswers } from "../forms/index.js";
import { importHistory, syncBusinessApp, syncFailed } from "../whatsapp/coexistence.js";
import { AD_RESULT, recordAdResult, sendAdResult } from "../whatsapp/ads.js";
import { warnAboutToken } from "../whatsapp/lifecycle.js";
import { emailAboutWaiting } from "../conversations/waitingEmail.js";
import { CONSENT_REPLY, consentKeyword, setConsent } from "../contacts/consent.js";
import { sendToConversation, showRead } from "../messages/outbound.js";

/**
 * Background processing.
 *
 * The webhook request only persists and enqueues; everything slow (automations,
 * AI inference, outbound sends) happens here. Jobs are rows in Postgres, run in-process,
 * so `startWorkers()` is all that a single-node deployment needs.
 */

export const descriptor = Object.freeze({
  name: "workers",
  phase: 4,
  description: "Background queue consumers.",
});

/**
 * Queue an inbound event for automation + AI processing.
 * @param {{ organizationId: string, type: string, conversationId: string|null, contactId: string|null, messageId?: string|null, text?: string|null, conversationCreated?: boolean }} event
 */
export async function enqueueInboundEvent(event) {
  const jobs = [];
  const key = (type) => (event.messageId ? { dedupeKey: `${type}:${event.messageId}` } : undefined);

  if (event.conversationCreated) {
    jobs.push(
      queue.enqueue(QUEUE_TOPIC.WEBHOOK_EVENT, {
        ...event,
        type: EVENT_TYPE.CONVERSATION_STARTED,
        text: null,
      }, key(EVENT_TYPE.CONVERSATION_STARTED)),
    );
  }

  if (event.ad) {
    jobs.push(
      queue.enqueue(QUEUE_TOPIC.WEBHOOK_EVENT, {
        ...event,
        type: EVENT_TYPE.AD_CONVERSATION_STARTED,
        // So a rule can look for one ad by the words in its headline.
        text: event.ad.headline,
      }, key(EVENT_TYPE.AD_CONVERSATION_STARTED)),
    );
  }

  jobs.push(queue.enqueue(QUEUE_TOPIC.WEBHOOK_EVENT, event, key(event.type)));
  await Promise.all(jobs);
}

async function confirmConsent({ organizationId, conversationId, messageId, consent }) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, organizationId },
    include: { contact: true },
  });
  if (!conversation) return;
  await sendToConversation({
    organizationId,
    conversation,
    contact: conversation.contact,
    text: CONSENT_REPLY[consent],
    essential: true,
    idempotencyKey: `consent:${messageId}`,
  });
}

/** A form's free text can hold a medical question, and the AI never reads forms. */
const isMedicalForm = ({ flowResponse }) => isMedicalQuestion(Object.values(flowResponse?.data ?? {}).join(" "));

async function escalateMedicalForm({ organizationId, conversationId, messageId }) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, organizationId, mode: CONVERSATION_MODE.AI },
    include: { contact: true },
  });
  if (!conversation) return false;

  await handOffMedical({
    organizationId,
    conversation,
    contact: conversation.contact,
    replyKey: `ai:${messageId}`,
  });
  return true;
}

/** Give a voice message its words. Saying only "stop" opts out, as typing it does. */
async function withSpokenWords(event) {
  if (event.type !== EVENT_TYPE.MESSAGE_RECEIVED || event.text || !event.messageId) return event;
  const text = await hearVoiceMessage(event);
  if (!text) return event;
  const consent = consentKeyword(text) === "out" ? "out" : null;
  if (consent) {
    await setConsent({
      organizationId: event.organizationId,
      contactId: event.contactId,
      optedIn: false,
      source: "voice",
    });
  }
  return { ...event, text, consent };
}

/**
 * Runs automations for the event, then lets the AI answer - unless an
 * automation already replied or handed the conversation to a human, in which
 * case exactly one responder has acted.
 */
export async function processInboundEvent(queued) {
  // Two contacts can become one while this waits, so the message says whose it is.
  const message = queued.messageId
    ? await prisma.message.findFirst({
        where: { id: queued.messageId, organizationId: queued.organizationId },
        select: { conversationId: true, contactId: true },
      })
    : null;
  const received = { ...queued, ...message };
  const wrote = [EVENT_TYPE.MESSAGE_RECEIVED, EVENT_TYPE.FLOW_COMPLETED].includes(received.type);
  if (wrote && received.messageId && received.conversationId) {
    // A person has this chat, so nobody else is going to answer.
    const chat = await getConversation(received);
    if (chat?.mode === CONVERSATION_MODE.HUMAN) {
      await notifyAboutChat({ ...received, kind: "message", key: received.messageId });
    }
  }

  const event = await withSpokenWords(received);

  // A consent keyword gets one fixed confirmation: no automation, no AI.
  if (event.consent) {
    await confirmConsent(event);
    return { automations: null, ai: { skipped: "consent-keyword" } };
  }

  if (event.type === EVENT_TYPE.FLOW_COMPLETED) {
    const submission = await saveAnswers(event);
    // Health answers go to a person and nowhere else, least of all a CRM.
    if (isMedicalForm(event)) {
      if (await escalateMedicalForm(event)) return { automations: null, ai: { skipped: "medical-handoff" } };
    } else if (submission) {
      // Before the rules run, so they can use what was just filled in.
      await applyAnswers(submission);
      await recordAdResult({
        organizationId: event.organizationId,
        contactId: event.contactId,
        event: AD_RESULT.FORM,
        key: `form:${submission.id}`,
      });
    }
  }

  const medical =
    event.type === EVENT_TYPE.MESSAGE_RECEIVED && event.messageId
      ? (await lookAtRecent(event)) || isMedicalQuestion(event.text)
      : isMedicalQuestion(event.text);

  const automated = await runAutomationsForEvent({
    organizationId: event.organizationId,
    event: {
      type: event.type,
      text: event.text ?? null,
      conversationId: event.conversationId ?? null,
      contactId: event.contactId ?? null,
      messageId: event.messageId ?? null,
      tags: event.tags ?? [],
      ...(event.comment ? { comment: event.comment } : {}),
    },
  });

  // An automated reply must not swallow a medical question; a person still has to see it.
  if (automated.handoff || (automated.messaged && !medical)) {
    logger.info("Skipping AI reply: automation already acted", {
      conversationId: event.conversationId,
      handoff: automated.handoff,
      messaged: automated.messaged,
    });
    if (automated.messaged && event.conversationId) {
      const conversation = await getConversation(event);
      if (conversation) await showRead({ organizationId: event.organizationId, conversation });
    }
    return { automations: automated, ai: { skipped: "automation-acted" } };
  }

  // The AI answers messages and filled-in forms, not lifecycle events: replying
  // to CONVERSATION_STARTED as well would double up with the actual message.
  if (![EVENT_TYPE.MESSAGE_RECEIVED, EVENT_TYPE.FLOW_COMPLETED].includes(event.type)) {
    return { automations: automated, ai: { skipped: "not-a-message-event" } };
  }

  const ai = await handleInboundWithAgent({
    organizationId: event.organizationId,
    conversationId: event.conversationId,
    messageId: event.messageId ?? null,
  });

  return { automations: automated, ai };
}

/** Every retry failed, so the customer has had no answer. Put a person on the chat. */
export async function handOffFailedEvent(event, error) {
  if (!event?.conversationId) return;
  const { organizationId, conversationId } = event;
  const conversation = await getConversation({ organizationId, conversationId });
  if (conversation?.mode === CONVERSATION_MODE.AI) {
    await setConversationMode({
      organizationId,
      conversationId,
      mode: CONVERSATION_MODE.HUMAN,
      reason: "The AI could not answer",
    });
  }
  await recordAudit({
    organizationId,
    actorType: "system",
    action: "message.processing_failed",
    entityType: "Conversation",
    entityId: conversationId,
    metadata: { event: event.type, error: error?.message, handedOff: true },
  });
}

/** Register handlers. Safe to call once per process. */
export function startWorkers() {
  // Errors propagate so the queue can retry; sends and runs are idempotent.
  queue.register(QUEUE_TOPIC.WEBHOOK_EVENT, processInboundEvent, { onFailed: handOffFailedEvent });
  queue.register(QUEUE_TOPIC.CAMPAIGN_SEND, sendToRecipient);
  queue.register(QUEUE_TOPIC.CAMPAIGN_START, startScheduledCampaign);
  queue.register(QUEUE_TOPIC.REMINDER_SEND, sendReminder);
  queue.register(QUEUE_TOPIC.INSTAGRAM_PUBLISH, publishPost);
  queue.register(QUEUE_TOPIC.WAITING_EMAIL, emailAboutWaiting);
  queue.register(QUEUE_TOPIC.PUSH_SEND, pushAboutChat);
  queue.register(QUEUE_TOPIC.AD_RESULT, sendAdResult);
  queue.register(QUEUE_TOPIC.FORM_TO_CRM, sendFormToCrm);
  queue.register(QUEUE_TOPIC.WHATSAPP_SYNC, syncBusinessApp, { onFailed: syncFailed });
  queue.register(QUEUE_TOPIC.WHATSAPP_HISTORY, importHistory);
  queue.register(QUEUE_TOPIC.WHATSAPP_TOKEN_EXPIRY, warnAboutToken);
  queue.start();
  Promise.all([resumeCampaigns(), resumeReminders(), resumePosts()]).catch((error) =>
    logger.warn("Could not resume scheduled work", { error: error.message }),
  );

  return { driver: "postgres", topics: Object.values(QUEUE_TOPIC) };
}
