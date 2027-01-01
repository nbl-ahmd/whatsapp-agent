import {
  CHANNEL,
  EVENT_TYPE,
  MESSAGE_STATUS,
  MESSAGE_TYPE,
} from "../../lib/constants.js";

/**
 * Translate raw Meta webhook payloads into the internal, provider-neutral event
 * model. Normalization is pure: no database access, so it is easy to test.
 *
 * Normalized inbound message:
 * {
 *   organizationId, channel, phoneNumberId, waId, whatsappUserId, profileName,
 *   externalMessageId, type, text, media, interactive, timestamp, raw
 * }
 */

const TYPE_MAP = {
  text: MESSAGE_TYPE.TEXT,
  image: MESSAGE_TYPE.IMAGE,
  document: MESSAGE_TYPE.DOCUMENT,
  audio: MESSAGE_TYPE.AUDIO,
  video: MESSAGE_TYPE.VIDEO,
  sticker: MESSAGE_TYPE.STICKER,
  location: MESSAGE_TYPE.LOCATION,
  contacts: MESSAGE_TYPE.CONTACTS,
  interactive: MESSAGE_TYPE.INTERACTIVE,
  button: MESSAGE_TYPE.INTERACTIVE,
  template: MESSAGE_TYPE.TEMPLATE,
  flow: MESSAGE_TYPE.FLOW,
};

const STATUS_MAP = {
  sent: MESSAGE_STATUS.SENT,
  delivered: MESSAGE_STATUS.DELIVERED,
  read: MESSAGE_STATUS.READ,
  failed: MESSAGE_STATUS.FAILED,
};

const MEDIA_TYPES = ["image", "document", "audio", "video", "sticker"];

function toDate(timestamp) {
  const seconds = Number(timestamp);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
}

export function mapMessageType(metaType) {
  return TYPE_MAP[metaType] ?? MESSAGE_TYPE.UNKNOWN;
}

export function mapStatus(metaStatus) {
  return STATUS_MAP[metaStatus] ?? null;
}

export function extractMedia(message) {
  for (const type of MEDIA_TYPES) {
    if (message?.[type]) return { type, ...message[type] };
  }
  return null;
}

function extractText(message) {
  return (
    message?.text?.body ??
    message?.button?.text ??
    message?.interactive?.button_reply?.title ??
    message?.interactive?.list_reply?.title ??
    null
  );
}

/**
 * A completed Flow arrives as `interactive.nfm_reply` with the submitted values
 * serialized in `response_json`. Parse it once here so the inbox and automation
 * engine do not each have to know Meta's envelope.
 */
export function extractFlowResponse(message) {
  const reply = message?.interactive?.nfm_reply;
  if (!reply) return null;

  let data = null;
  if (typeof reply.response_json === "string") {
    try {
      data = JSON.parse(reply.response_json);
    } catch {
      data = { raw: reply.response_json };
    }
  } else if (reply.response_json && typeof reply.response_json === "object") {
    data = reply.response_json;
  }

  return {
    name: reply.name ?? "flow",
    body: reply.body ?? null,
    data,
  };
}

/**
 * Flatten a webhook payload into message changes carrying the phone number id
 * used for tenant resolution.
 */
export function extractMessageChanges(payload) {
  const changes = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field && change.field !== "messages") continue;
      changes.push({
        wabaId: entry.id ?? null,
        phoneNumberId: change.value?.metadata?.phone_number_id ?? null,
        value: change.value ?? {},
      });
    }
  }
  return changes;
}

/** Voice calls come in their own webhook field, `calls`. */
export function extractCallChanges(payload) {
  const changes = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      if (change?.field !== "calls") continue;
      changes.push({
        wabaId: entry.id ?? null,
        phoneNumberId: change.value?.metadata?.phone_number_id ?? null,
        value: { calls: change.value?.calls, contacts: change.value?.contacts },
      });
    }
  }
  return changes;
}

export function deriveEventType(payload) {
  for (const change of extractMessageChanges(payload)) {
    if ((change.value.messages?.length ?? 0) > 0) return EVENT_TYPE.MESSAGE_RECEIVED;
    if ((change.value.statuses?.length ?? 0) > 0) return EVENT_TYPE.MESSAGE_STATUS;
  }
  for (const change of extractCallChanges(payload)) {
    if (!change.value.calls?.length) continue;
    return change.value.calls.some((call) => call.event === "connect")
      ? EVENT_TYPE.CALL_RECEIVED
      : EVENT_TYPE.CALL_ENDED;
  }
  return null;
}

/**
 * Who sent this. Meta leaves the phone number out for people with a username, so
 * either id can be missing. Ids come from the event itself; the contact list only
 * adds the other id of the same person, never a guess.
 */
function sender({ from, from_user_id: fromUserId }, contacts = []) {
  const known = (contacts ?? []).find(
    (contact) =>
      (fromUserId && contact?.user_id === fromUserId) || (!fromUserId && from && contact?.wa_id === from),
  );
  const shown = known ?? (contacts?.length === 1 ? contacts[0] : null);
  const username = shown?.profile?.username;
  return {
    waId: from || known?.wa_id || null,
    whatsappUserId: fromUserId || known?.user_id || null,
    profileName: shown?.profile?.name ?? (username ? `@${username}` : null),
  };
}

const IDENTITY_CHANGES = ["user_changed_number", "user_changed_user_id"];

/**
 * Someone changed their number, which also gives them a new user id. Null for
 * every other message.
 */
export function normalizeIdentityChange(message) {
  const { system } = message;
  if (message.type !== "system" || !IDENTITY_CHANGES.includes(system?.type)) return null;
  return {
    previous: {
      waId: message.from && message.from !== system.wa_id ? message.from : null,
      whatsappUserId: system.previous_user_id ?? null,
    },
    next: { waId: system.wa_id ?? null, whatsappUserId: system.user_id ?? null },
  };
}

export function normalizeInboundMessage({ organizationId, phoneNumberId, message, contacts }) {
  const flowResponse = extractFlowResponse(message);

  return {
    kind: "message",
    organizationId,
    channel: CHANNEL.WHATSAPP,
    phoneNumberId,
    externalMessageId: message.id,
    ...sender(message, contacts),
    type: flowResponse ? MESSAGE_TYPE.FLOW : mapMessageType(message.type),
    text: extractText(message),
    media: extractMedia(message),
    interactive: message.interactive ?? null,
    flowResponse,
    location: message.location ?? null,
    context: message.context ?? null,
    timestamp: toDate(message.timestamp),
    raw: message,
  };
}

/** Meta's reference gives one status; its example shows a list. */
function callFailed(status) {
  return [status].flat().some((value) => String(value).toUpperCase() === "FAILED");
}

export function normalizeCall({ organizationId, phoneNumberId, call, contacts }) {
  const { session, ...rest } = call;
  const seconds = Number(call.duration);

  return {
    kind: "call",
    organizationId,
    channel: CHANNEL.WHATSAPP,
    phoneNumberId,
    externalCallId: call.id ?? null,
    event: call.event === "connect" ? "started" : call.event === "terminate" ? "ended" : null,
    fromCustomer: call.direction !== "BUSINESS_INITIATED",
    ...sender(call, contacts),
    offer: session?.sdp_type === "offer" ? (session.sdp ?? null) : null,
    failed: callFailed(call.status),
    durationSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null,
    error: call.errors?.[0] ?? null,
    timestamp: toDate(call.timestamp),
    raw: rest,
  };
}

export function normalizeMessageStatus({ organizationId, phoneNumberId, status }) {
  // In a group the recipient is the group, not a person.
  const person = status.recipient_type !== "group";
  return {
    kind: "status",
    organizationId,
    channel: CHANNEL.WHATSAPP,
    phoneNumberId,
    externalMessageId: status.id,
    status: mapStatus(status.status),
    recipientId: status.recipient_id ?? null,
    waId: (person && status.recipient_id) || null,
    whatsappUserId: (person && status.recipient_user_id) || null,
    conversationCategory: status.conversation?.category ?? null,
    error: status.errors?.[0] ?? null,
    timestamp: toDate(status.timestamp),
    raw: status,
  };
}
