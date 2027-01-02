import { createHash } from "node:crypto";
import { logger } from "../../lib/logger.js";
import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { consentKeyword, setConsent } from "../contacts/consent.js";
import { changeWhatsAppIdentity, linkWhatsAppIds } from "../contacts/identity.js";
import { upsertContact } from "../contacts/service.js";
import {
  findOrCreateConversation,
  recordConversationActivity,
} from "../conversations/service.js";
import {
  persistInboundMessage,
  updateMessageStatusByExternalId,
} from "../messages/service.js";
import { EVENT_TYPE } from "../../lib/constants.js";
import { isBlockedNumber } from "../whatsapp/blocked.js";
import { enqueueHistory, importPhoneContacts, recordPhoneReply } from "../whatsapp/coexistence.js";
import { recordAdClick } from "../whatsapp/ads.js";
import { applyAccountChange } from "../whatsapp/lifecycle.js";
import { resolvePhoneNumberContext } from "../whatsapp/credentials.js";
import { handleCallWebhook } from "../calls/index.js";
import { enqueueInboundEvent } from "../workers/index.js";
import {
  deriveEventType,
  extractAccountChanges,
  extractBusinessAppChanges,
  extractCallChanges,
  extractMessageChanges,
  normalizeIdentityChange,
  normalizeInboundMessage,
  normalizeMessageStatus,
} from "./normalize.js";

/**
 * Webhook processing pipeline.
 *
 * 1. persist raw event (idempotent via payload hash)
 * 2. resolve tenant by phone_number_id
 * 3. normalize into internal events
 * 4. upsert contact + conversation, persist message / apply status
 *
 * No AI or automation runs here; those will be queued in later phases.
 */

export function hashWebhookPayload(rawBody) {
  return createHash("sha256").update(rawBody, "utf8").digest("hex");
}

export async function handleWhatsAppWebhook({ rawBody, payload, headers, accounts = [] }) {
  const externalEventId = hashWebhookPayload(rawBody);
  const changes = [
    ...extractMessageChanges(payload),
    ...extractCallChanges(payload),
    ...extractBusinessAppChanges(payload),
  ];

  // Resolve the tenant before persisting, so the raw event is never stored
  // without its organization once a phone number is known.
  const resolved = [];
  let organizationId = null;
  const blocked = new Set();

  for (const change of changes) {
    const phoneNumber = await resolvePhoneNumberContext(change.phoneNumberId);
    if (!phoneNumber) {
      logger.warn("Webhook received for unknown phone number", {
        phoneNumberId: change.phoneNumberId,
        wabaId: change.wabaId,
      });
      continue;
    }

    if (isBlockedNumber(phoneNumber)) {
      blocked.add(change.phoneNumberId);
      continue;
    }

    organizationId ??= phoneNumber.organizationId;
    resolved.push({ change, phoneNumber });
  }

  // Nothing belonging to a blocked number is stored, not even the raw event.
  if (blocked.size && blocked.size === new Set(changes.map((c) => c.phoneNumberId)).size) {
    return { duplicate: false, processed: 0, errors: [] };
  }

  const news = extractAccountChanges(payload).flatMap((change) =>
    accounts.filter((account) => account.wabaId === change.wabaId).map((account) => ({ change, account })),
  );
  organizationId ??= news[0]?.account.organizationId ?? null;

  let event;
  try {
    event = await prisma.webhookEvent.create({
      data: {
        source: "whatsapp",
        externalEventId,
        eventType: deriveEventType(payload),
        organizationId,
        payload: blocked.size ? withoutNumbers(payload, blocked) : payload,
        headers: headers ?? undefined,
      },
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    // A redelivery of an event that never finished must be processed again.
    event = await prisma.webhookEvent.findUnique({ where: { externalEventId } });
    if (!event || event.status === "processed" || event.status === "ignored") {
      logger.info("Duplicate webhook delivery ignored", { externalEventId });
      return { duplicate: true, processed: 0, errors: [] };
    }
  }

  const errors = [];
  let processed = 0;

  for (const { change, phoneNumber } of resolved) {
    try {
      processed += await processChange({ phoneNumber, value: change.value, eventId: event.id });
    } catch (error) {
      errors.push(error.message);
      logger.error("Failed to process webhook change", {
        phoneNumberId: change.phoneNumberId,
        error: error.message,
      });
    }
  }

  for (const { change, account } of news) {
    try {
      if (await applyAccountChange({ account, change, eventId: event.id })) processed += 1;
    } catch (error) {
      errors.push(error.message);
      logger.error("Failed to process account news", { event: change.event, error: error.message });
    }
  }

  const status = errors.length > 0 ? "failed" : processed > 0 ? "processed" : "ignored";
  await prisma.webhookEvent.update({
    where: { id: event.id },
    data: {
      organizationId,
      status,
      error: errors[0] ?? null,
      processedAt: new Date(),
    },
  });

  return { duplicate: false, processed, errors };
}

/** The same payload without the changes that belong to these numbers. */
export function withoutNumbers(payload, phoneNumberIds) {
  return {
    ...payload,
    entry: (payload.entry ?? []).map((entry) => ({
      ...entry,
      changes: (entry.changes ?? []).filter(
        (change) => !phoneNumberIds.has(String(change?.value?.metadata?.phone_number_id)),
      ),
    })),
  };
}

async function processChange({ phoneNumber, value, eventId }) {
  let processed = 0;

  for (const message of value.messages ?? []) {
    const result = await processInboundMessage({
      phoneNumber,
      message,
      contacts: value.contacts,
    });
    if (result) processed += 1;
  }

  for (const status of value.statuses ?? []) {
    const result = await processMessageStatus({ phoneNumber, status });
    if (result) processed += 1;
  }

  for (const call of value.calls ?? []) {
    const result = await handleCallWebhook({ phoneNumber, call, contacts: value.contacts });
    if (result) processed += 1;
  }

  for (const echo of value.echoes ?? []) {
    if (await recordPhoneReply({ phoneNumber, echo })) processed += 1;
  }

  if (value.phoneContacts) processed += await importPhoneContacts({ phoneNumber, contacts: value.phoneContacts });

  // Up to months of chats: far too much to save before Meta stops waiting.
  if (value.history?.length) {
    await enqueueHistory({ phoneNumber, eventId });
    processed += 1;
  }

  return processed;
}

function previewFor(normalized) {
  if (normalized.flowResponse) return "Flow response received";
  if (normalized.text) return normalized.text;
  if (normalized.media?.caption) return normalized.media.caption;
  if (normalized.media?.filename) return normalized.media.filename;
  return `[${normalized.type}]`;
}

/**
 * A submitted Flow is raised only as FLOW_COMPLETED. Raising it as an ordinary
 * message too would let the AI and a workflow both answer the same submission.
 */
function flowOrMessageEvent({ flowResponse, text, media }) {
  // Words under a photo count as much as words on their own.
  if (!flowResponse) return { type: EVENT_TYPE.MESSAGE_RECEIVED, text: text ?? media?.caption ?? null };
  return {
    type: EVENT_TYPE.FLOW_COMPLETED,
    // Workflows that listen for FLOW_COMPLETED act on the submitted values.
    text: flowResponse.data === null ? null : JSON.stringify(flowResponse.data),
    flowResponse,
  };
}

export async function processInboundMessage({ phoneNumber, message, contacts }) {
  // A 👍 on something we said is not a message, so nobody has to answer it.
  if (message.type === "reaction") return null;

  const organizationId = phoneNumber.organizationId;

  // WhatsApp telling us about a new number, not the customer saying something.
  const change = normalizeIdentityChange(message);
  if (change) return changeWhatsAppIdentity({ organizationId, ...change });

  const normalized = normalizeInboundMessage({
    organizationId,
    phoneNumberId: phoneNumber.phoneNumberId,
    message,
    contacts,
  });

  // Nobody to attach it to. The raw event is kept; guessing would mix customers.
  if (!normalized.waId && !normalized.whatsappUserId) {
    logger.warn("A message came without any sender id and was skipped", {
      externalMessageId: normalized.externalMessageId,
    });
    return null;
  }

  const contact = await upsertContact(normalized);

  const { conversation, created } = await findOrCreateConversation({
    organizationId,
    contactId: contact.id,
    phoneNumberId: phoneNumber.id,
  });

  const persisted = await persistInboundMessage({
    organizationId,
    contactId: contact.id,
    conversationId: conversation.id,
    phoneNumberId: phoneNumber.id,
    normalized,
  });

  // STOP always counts. START only means something from someone who opted out.
  let consent = consentKeyword(normalized.text);
  if (consent === "in" && !contact.optedOutAt) consent = null;

  if (!persisted) {
    const earlier = await prisma.message.findUnique({
      where: { externalMessageId: normalized.externalMessageId },
    });
    if (earlier?.organizationId === organizationId && earlier.direction === "inbound") {
      await enqueueInboundEvent({
        organizationId,
        conversationId: earlier.conversationId,
        contactId: earlier.contactId,
        messageId: earlier.id,
        tags: contact.tags ?? [],
        ...flowOrMessageEvent(normalized),
        consent: consentKeyword(normalized.text) === "out" ? "out" : null,
      });
    }
    logger.info("Duplicate inbound message ignored", {
      externalMessageId: normalized.externalMessageId,
    });
    return null;
  }

  if (normalized.ad) {
    await recordAdClick({ phoneNumber, contactId: contact.id, message: persisted, ad: normalized.ad });
  }

  // Recorded now, not in the background, so no send can slip in before it.
  if (consent) {
    await setConsent({
      organizationId,
      contactId: contact.id,
      optedIn: consent === "in",
      source: "keyword",
    });
  }

  // Webhooks must return fast: automations and AI run in the background queue.
  const baseEvent = {
    organizationId,
    conversationId: conversation.id,
    contactId: contact.id,
    messageId: persisted.id,
    tags: contact.tags ?? [],
  };

  await enqueueInboundEvent({
    ...baseEvent,
    ...flowOrMessageEvent(normalized),
    conversationCreated: created && !consent,
    ad: consent ? null : normalized.ad,
    consent,
  });

  await recordConversationActivity(conversation.id, {
    preview: previewFor(normalized),
    at: normalized.timestamp,
    incrementUnread: true,
  });

  return { message: persisted, conversation, contact, conversationCreated: created };
}

export async function processMessageStatus({ phoneNumber, status }) {
  const normalized = normalizeMessageStatus({
    organizationId: phoneNumber.organizationId,
    phoneNumberId: phoneNumber.phoneNumberId,
    status,
  });

  if (!normalized.status) return null;

  const message = await updateMessageStatusByExternalId({
    organizationId: phoneNumber.organizationId,
    pricing: normalized.pricing,
    externalMessageId: normalized.externalMessageId,
    status: normalized.status,
    timestamp: normalized.timestamp,
    error: normalized.error,
  });
  // Delivery reports name both ids, so people we write to are linked as well.
  if (message?.organizationId === normalized.organizationId) {
    await linkWhatsAppIds({ ...normalized, contactId: message.contactId });
  }
  return message;
}
