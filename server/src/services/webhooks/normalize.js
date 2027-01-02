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

/** Fields Meta sends only for numbers that are also in the WhatsApp Business app. */
const BUSINESS_APP_FIELDS = {
  smb_message_echoes: ({ message_echoes: echoes }) => ({ echoes: echoes ?? [] }),
  smb_app_state_sync: ({ state_sync: contacts }) => ({ phoneContacts: contacts ?? [] }),
  history: ({ history }) => ({ history: history ?? [] }),
};

export function extractBusinessAppChanges(payload) {
  const changes = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      if (!Object.hasOwn(BUSINESS_APP_FIELDS, change?.field ?? "") || !change.value) continue;
      changes.push({
        wabaId: entry.id ?? null,
        phoneNumberId: change.value.metadata?.phone_number_id ?? null,
        value: BUSINESS_APP_FIELDS[change.field](change.value),
      });
    }
  }
  return changes;
}

const HISTORY_STATUS = { ...STATUS_MAP, played: MESSAGE_STATUS.READ, pending: MESSAGE_STATUS.SENT, error: MESSAGE_STATUS.FAILED };

/** One batch of old chats, as people with their messages. Meta's batches can arrive in any order. */
export function normalizeHistory(item) {
  const threads = (item.threads ?? []).map((thread) => {
    const waId = String(thread.context?.wa_id ?? thread.id ?? "");
    return {
      waId,
      messages: (thread.messages ?? [])
        .filter((message) => message.id && !["reaction", "system", "revoke", "edit"].includes(message.type))
        .map((message) => {
          const inbound = String(message.from ?? "") === waId;
          return {
            externalMessageId: message.id,
            direction: inbound ? "inbound" : "outbound",
            status: inbound
              ? MESSAGE_STATUS.RECEIVED
              : (HISTORY_STATUS[String(message.history_context?.status).toLowerCase()] ?? MESSAGE_STATUS.SENT),
            type: mapMessageType(message.type),
            text: extractText(message),
            media: extractMedia(message),
            timestamp: toDate(message.timestamp),
          };
        }),
    };
  });
  return {
    threads: threads.filter((thread) => thread.waId && thread.messages.length),
    progress: Number(item.metadata?.progress ?? 0),
    // The owner can keep their old chats to themselves.
    declined: (item.errors ?? []).some((error) => error.code === 2593109),
  };
}

/** A message the owner typed on their phone. Null for an edit or a deletion. */
export function normalizeEcho(message) {
  if (!message?.id || ["reaction", "revoke", "edit", "system"].includes(message.type)) return null;
  return {
    externalMessageId: message.id,
    waId: message.to ?? null,
    type: mapMessageType(message.type),
    text: extractText(message),
    media: extractMedia(message),
    location: message.location ?? null,
    timestamp: toDate(message.timestamp),
    raw: message,
  };
}

/** Someone in the phone's address book. Null when they were removed or have no number. */
export function normalizePhoneContact({ type, action, contact } = {}) {
  if (type !== "contact" || action !== "add" || !contact?.phone_number) return null;
  return { waId: contact.phone_number, name: contact.full_name ?? contact.first_name ?? null };
}

/**
 * News about a whole account, such as being disconnected. There is no phone number
 * in it. For partner events `entry.id` is the partner's business, not the account.
 */
export function extractAccountChanges(payload) {
  const changes = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      if (change?.field !== "account_update" || !change.value?.event) continue;
      const { value } = change;
      const wabaId = value.waba_info?.waba_id ?? entry.id;
      if (!wabaId) continue;
      changes.push({
        wabaId: String(wabaId),
        event: String(value.event),
        reason: value.disconnection_info?.reason ?? null,
        banState: value.ban_info?.waba_ban_state ?? null,
        restrictions: (value.restriction_info ?? []).map((item) => item.restriction_type).filter(Boolean),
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
  if (extractBusinessAppChanges(payload).length) return "BUSINESS_APP_SYNC";
  // Not an EVENT_TYPE: businesses cannot build workflows on it.
  if (extractAccountChanges(payload).length) return "ACCOUNT_UPDATED";
  return null;
}

/** The ad or post this message came from. */
function extractAd(referral) {
  if (!referral) return null;
  const text = (value, max) => (value ? String(value).slice(0, max) : null);
  return {
    adId: text(referral.source_id, 64),
    clickId: text(referral.ctwa_clid, 1000),
    headline: text(referral.headline, 300),
    url: text(referral.source_url, 1000),
  };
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
    ad: extractAd(message.referral),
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
    // Meta is retiring `billable`, so only these two are kept.
    pricing: status.pricing?.category
      ? { pricingCategory: String(status.pricing.category), pricingType: status.pricing.type ?? null }
      : null,
    error: status.errors?.[0] ?? null,
    timestamp: toDate(status.timestamp),
    raw: status,
  };
}
