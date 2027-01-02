import { AsyncLocalStorage } from "node:async_hooks";
import { recordFormSent, withFormToken } from "../forms/index.js";
import { assertWithinPlan } from "../plans/index.js";
import { randomUUID } from "node:crypto";
import { CHANNEL } from "../../lib/constants.js";
import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { whatsAppAddress } from "../contacts/identity.js";
import { upsertContact, upsertInstagramContact } from "../contacts/service.js";
import { findOrCreateConversation, recordConversationActivity } from "../conversations/service.js";
import { sendPrivateReply, sendSenderAction, sendText as sendInstagramText } from "../instagram/api.js";
import { decryptSecret } from "../../lib/crypto.js";
import { logger } from "../../lib/logger.js";
import { isBlockedNumber } from "../whatsapp/blocked.js";
import { getMetaConfig } from "../settings/index.js";
import { resolveAccessToken, resolvePhoneNumberContext } from "../whatsapp/credentials.js";
import { isWhatsAppUserId } from "../whatsapp/recipient.js";
import {
  markRead as markWhatsAppRead,
  sendAudio as sendWhatsAppAudio,
  sendDocument as sendWhatsAppDocument,
  sendImage as sendWhatsAppImage,
  sendInteractive as sendWhatsAppInteractive,
  sendLocation as sendWhatsAppLocation,
  sendTemplate as sendWhatsAppTemplate,
  sendText as sendWhatsAppText,
  uploadFile as uploadWhatsAppFile,
} from "../whatsapp/service.js";
import { markMessageFailed, markMessageSent, persistOutboundMessage } from "./service.js";

/**
 * Single outbound messaging abstraction. Persists the message first, then sends
 * it through the WhatsApp provider, then records the delivery state. All
 * outbound sends (inbox, automation, AI, WhatsApp page) must go through here.
 *
 * The provider is chosen per phone number: "meta" calls the Graph API,
 * "simulator" records the message and returns a fake provider id so the whole
 * pipeline can be exercised locally without Meta credentials.
 */

const unmetered = new AsyncLocalStorage();

/** Everything sent inside `task` is outside the monthly message limit. */
export const withoutMessageLimit = (task) => unmetered.run(true, task);

export const PROVIDER_MODE = Object.freeze({ META: "meta", SIMULATOR: "simulator" });

export const MESSAGE_TYPES = Object.freeze([
  "text",
  "image",
  "document",
  "audio",
  "template",
  "interactive",
  "location",
]);

// WhatsApp shows up to three options as buttons and up to ten as a list.
export const MAX_BUTTONS = 3;
export const MAX_CHOICES = 10;
const CHOICE_TITLE_MAX = 20;
const LIST_TITLE_MAX = 24;
const WHATSAPP_BODY_MAX = 1024;

/** Shorten without cutting a word or a price in half. */
function shortTitle(value, longest) {
  const title = String(value ?? "").replace(/\s+/g, " ").trim();
  if (title.length <= longest) return title;
  const main = title.split(/ [([–—-]|: /)[0].trim();
  if (main && main.length <= longest) return main;
  const cut = main.slice(0, longest + 1);
  return (cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut.slice(0, longest)).trim();
}

/** Clean a list of tap-to-answer options: short, unique, at most ten. */
export function normalizeChoices(choices, { titleMax } = {}) {
  if (!Array.isArray(choices)) return [];
  const longest = titleMax ?? (choices.length > MAX_BUTTONS ? LIST_TITLE_MAX : CHOICE_TITLE_MAX);
  const seen = new Set();
  const clean = [];
  for (const choice of choices) {
    const title = shortTitle(choice, longest);
    const key = title.toLowerCase();
    if (!title || seen.has(key)) continue;
    seen.add(key);
    clean.push(title);
    if (clean.length === MAX_CHOICES) break;
  }
  return clean;
}

function whatsAppButtons(text, choices) {
  return {
    type: "button",
    body: { text },
    action: {
      buttons: choices.map((title, index) => ({
        type: "reply",
        reply: { id: `choice:${index}`, title },
      })),
    },
  };
}

function whatsAppList(text, choices) {
  return {
    type: "list",
    body: { text },
    action: {
      button: "See options",
      sections: [{ rows: choices.map((title, index) => ({ id: `choice:${index}`, title })) }],
    },
  };
}

async function resolveContext({ organizationId, phoneNumberId }) {
  const context = await resolvePhoneNumberContext(phoneNumberId);
  if (!context || context.organizationId !== organizationId) {
    throw new NotFoundError("WhatsApp phone number not found for this organization");
  }
  return context;
}

// A practice number has nowhere to put a file, so its id leads nowhere.
export const PRACTICE_MEDIA = "sim_media_";

/** Give Meta a recording to send later. Returns its media id, or null in practice mode. */
export async function uploadVoice({ organizationId, phoneNumberId, audio }) {
  const id = await uploadFile({
    organizationId,
    phoneNumberId,
    data: audio,
    type: "audio/ogg; codecs=opus",
    filename: "voice.ogg",
  });
  return id?.startsWith(PRACTICE_MEDIA) ? null : id;
}

/** Give Meta a file to send later. Returns its media id. */
export async function uploadFile({ organizationId, phoneNumberId, ...file }) {
  const context = await resolveContext({ organizationId, phoneNumberId });
  if (isBlockedNumber(context)) throw new ValidationError("This number is blocked on this server");
  if (context.providerMode === PROVIDER_MODE.SIMULATOR) return `${PRACTICE_MEDIA}${randomUUID()}`;
  const meta = await getMetaConfig({ organizationId });
  return uploadWhatsAppFile({
    ...file,
    phoneNumberId: context.phoneNumberId,
    accessToken: resolveAccessToken(context.whatsappAccount, meta.accessToken),
    baseUrl: meta.graphApiBaseUrl,
    version: meta.graphApiVersion,
  });
}

const SIGN_TIMEOUT_MS = 5000;
// WhatsApp takes "typing…" away after 25 seconds.
const TYPING_AGAIN_MS = 20_000;

/**
 * Show the customer that their latest message was read, and that an answer is
 * being written. A nicety: it never throws and never holds up a reply for long.
 */
export async function showRead({ organizationId, conversation, typing = false }) {
  try {
    const recent = await prisma.message.findMany({
      where: { conversationId: conversation.id, organizationId, direction: "inbound", externalMessageId: { not: null } },
      orderBy: [{ timestamp: "desc" }, { createdAt: "desc" }],
      take: 10,
      include: { contact: true },
    });
    // A call is kept as a message too, but Meta cannot mark it as read.
    const latest = recent.find((message) => !message.context?.call);
    if (!latest) return;

    if (conversation.channel === CHANNEL.INSTAGRAM) {
      const account = await prisma.instagramAccount.findFirst({
        where: { id: conversation.instagramAccountId, organizationId, status: "connected" },
      });
      if (!account) return;
      const to = { igUserId: account.igUserId, accessToken: decryptSecret(account.accessToken), to: latest.contact.instagramId };
      await sendSenderAction({ ...to, action: "mark_seen" });
      if (typing) await sendSenderAction({ ...to, action: "typing_on" });
      return;
    }

    const context = await resolveContext({ organizationId, phoneNumberId: conversation.phoneNumberId });
    if (isBlockedNumber(context) || context.providerMode === PROVIDER_MODE.SIMULATOR) return;
    const meta = await getMetaConfig({ organizationId });
    await markWhatsAppRead({
      phoneNumberId: context.phoneNumberId,
      accessToken: resolveAccessToken(context.whatsappAccount, meta.accessToken),
      messageId: latest.externalMessageId,
      typing,
      baseUrl: meta.graphApiBaseUrl,
      version: meta.graphApiVersion,
      timeoutMs: SIGN_TIMEOUT_MS,
    });
  } catch (error) {
    logger.warn("Could not show a message as read", { conversationId: conversation.id, error: error.message });
  }
}

/**
 * Keep "typing…" on screen while an answer is made. Await the returned function
 * before sending, or a late "typing…" could appear under the answer.
 */
export function keepTyping({ organizationId, conversation }) {
  const show = () => showRead({ organizationId, conversation, typing: true });
  let last = show();
  const timer = setInterval(() => {
    last = last.then(show);
  }, TYPING_AGAIN_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    return last;
  };
}

function simulateDelivery(context) {
  return {
    externalMessageId: `sim_${randomUUID()}`,
    response: {
      simulator: true,
      phoneNumberId: context.phoneNumberId,
      deliveredAt: new Date().toISOString(),
    },
  };
}

// A send still "queued" after this long was interrupted; its outcome is unknown.
const STALE_SEND_MS = 2 * 60_000;

/**
 * A key is used for at most one send attempt. Resending when we cannot know
 * whether Meta accepted the first one could message the customer twice.
 */
async function previousAttempt({ organizationId, idempotencyKey }) {
  const message = await prisma.message.findUnique({
    where: { organizationId_idempotencyKey: { organizationId, idempotencyKey } },
    include: { contact: true, conversation: true },
  });
  if (!message) return null;

  if (message.status === "failed") {
    throw new ConflictError(`This message already failed: ${message.error ?? "unknown error"}`);
  }
  if (message.status === "queued") {
    if (Date.now() - message.createdAt.getTime() > STALE_SEND_MS) {
      await markMessageFailed(message.id, "Send was interrupted; check the phone before resending");
    }
    throw new ConflictError("This message is already being sent", { sending: true });
  }

  const { contact, conversation, ...record } = message;
  return { message: record, contact, conversation, providerResponse: null, duplicate: true };
}

/** A known contact by our id, or whoever `to` names: a phone number or a WhatsApp user id. */
async function findRecipient({ organizationId, contactId, to }) {
  if (!contactId) {
    return upsertContact({ organizationId, ...(isWhatsAppUserId(to) ? { whatsappUserId: to } : { waId: to }) });
  }
  const contact = await prisma.contact.findFirst({ where: { id: contactId, organizationId } });
  if (!contact) throw new NotFoundError("Contact not found");
  if (!whatsAppAddress(contact)) throw new ValidationError("This contact has no WhatsApp number");
  return prisma.contact.update({ where: { id: contact.id }, data: { lastSeenAt: new Date() } });
}

/**
 * Shared delivery path for every outbound type.
 */
async function deliver({
  organizationId,
  phoneNumberId,
  contactId,
  to,
  type,
  text,
  media,
  template,
  interactive,
  location,
  send,
  idempotencyKey = null,
  maskAs = null,
}) {
  if (idempotencyKey) {
    const previous = await previousAttempt({ organizationId, idempotencyKey });
    if (previous) return previous;
  }

  const context = await resolveContext({ organizationId, phoneNumberId });
  if (isBlockedNumber(context)) {
    throw new ValidationError("This number is blocked on this server");
  }
  const meta = await getMetaConfig({ organizationId });
  const accessToken = resolveAccessToken(context.whatsappAccount, meta.accessToken);

  const contact = await findRecipient({ organizationId, contactId, to });
  // Templates are business-initiated. Ordinary replies stay possible, because
  // WhatsApp only allows them after the customer has written again.
  if (type === "template" && contact.optedOutAt) {
    throw new ValidationError("This contact has opted out of messages");
  }

  const { conversation } = await findOrCreateConversation({
    organizationId,
    contactId: contact.id,
    phoneNumberId: context.id,
  });

  return record({
    organizationId,
    contact,
    conversation,
    account: { phoneNumberId: context.id },
    type,
    text,
    media,
    template,
    interactive,
    location,
    idempotencyKey,
    maskAs,
    transmit: () =>
      context.providerMode === PROVIDER_MODE.SIMULATOR
        ? simulateDelivery(context)
        : send({
            accessToken: accessToken ?? null,
            // Callers may pass our record id; Meta needs its own.
            phoneNumberId: context.phoneNumberId,
            to: contactId ? whatsAppAddress(contact) : to,
            baseUrl: meta.graphApiBaseUrl,
            version: meta.graphApiVersion,
          }),
  });
}

/** Store the message, send it, and record what happened. */
async function record({
  organizationId,
  contact,
  conversation,
  account,
  type,
  text,
  media,
  template,
  interactive,
  location,
  idempotencyKey,
  maskAs = null,
  transmit,
}) {
  if (!unmetered.getStore()) await assertWithinPlan(organizationId, "monthlyMessages");

  let message;
  try {
    message = await persistOutboundMessage({
      organizationId,
      contactId: contact.id,
      conversationId: conversation.id,
      ...account,
      type,
      // A secret is sent but never stored or shown in the inbox.
      text: maskAs ?? text,
      media,
      template: maskAs && template ? { ...template, components: null } : template,
      interactive,
      location,
      idempotencyKey,
    });
  } catch (error) {
    if (!idempotencyKey || !isUniqueConstraintError(error)) throw error;
    return previousAttempt({ organizationId, idempotencyKey });
  }

  try {
    const { externalMessageId, response } = await transmit();

    const sent = await markMessageSent(message.id, externalMessageId);
    await recordConversationActivity(conversation.id, {
      preview:
        maskAs ??
        text ??
        media?.caption ??
        media?.filename ??
        location?.name ??
        (template ? `Template: ${template.name}` : `[${type}]`),
      at: new Date(),
      resetUnread: true,
    });

    return { message: sent, contact, conversation, providerResponse: response };
  } catch (error) {
    await markMessageFailed(message.id, error.message);
    throw error;
  }
}

// Instagram allows a reply only this long after the person's last message.
const INSTAGRAM_WINDOW_MS = 24 * 60 * 60_000;
const INSTAGRAM_MAX_BYTES = 1000;

/** Break long text at word boundaries so each part fits Instagram's byte limit. */
function instagramParts(text) {
  const parts = [];
  let part = "";
  // Words keep their trailing space; `for...of` never splits a character.
  for (const word of String(text ?? "").match(/\S+\s*|\s+/g) ?? []) {
    if (Buffer.byteLength(part + word) <= INSTAGRAM_MAX_BYTES) {
      part += word;
      continue;
    }
    if (part.trim()) parts.push(part.trim());
    part = "";
    for (const character of word) {
      if (Buffer.byteLength(part + character) > INSTAGRAM_MAX_BYTES) {
        parts.push(part);
        part = "";
      }
      part += character;
    }
  }
  if (part.trim()) parts.push(part.trim());
  return parts;
}

/**
 * Answer a comment with a direct message. This is what turns a commenter into a
 * contact with a conversation; their answer then arrives like any other DM.
 */
export function sendCommentReply({ essential = false, ...reply }) {
  return essential ? unmetered.run(true, () => commentReply(reply)) : commentReply(reply);
}

async function commentReply({ organizationId, comment, text }) {
  // Keyed on the comment, not the rule: Meta allows one private reply each.
  const idempotencyKey = `comment:${comment.id}`;
  const previous = await previousAttempt({ organizationId, idempotencyKey });
  if (previous) return previous;

  const body = requireText(text);
  const account = await prisma.instagramAccount.findFirst({
    where: { id: comment.instagramAccountId, organizationId, status: "connected" },
  });
  if (!account) {
    throw new ValidationError("Connect the Instagram account again before sending");
  }

  const contact = await upsertInstagramContact({
    organizationId,
    instagramId: comment.fromId,
    profileName: comment.username ? `@${comment.username}` : null,
  });
  const { conversation } = await findOrCreateConversation({
    organizationId,
    contactId: contact.id,
    channel: CHANNEL.INSTAGRAM,
    instagramAccountId: account.id,
  });

  return record({
    organizationId,
    contact,
    conversation,
    account: { channel: CHANNEL.INSTAGRAM, instagramAccountId: account.id },
    type: "text",
    text: body,
    idempotencyKey,
    transmit: async () => {
      const response = await sendPrivateReply({
        igUserId: account.igUserId,
        accessToken: decryptSecret(account.accessToken),
        commentId: comment.id,
        text: body,
      });
      return { externalMessageId: response.message_id, response };
    },
  });
}

/** Automated replies may be long; send them as several messages. */
async function sendInstagramParts({ text, idempotencyKey = null, choices, ...message }) {
  let result;
  const parts = instagramParts(text);
  for (const [index, part] of parts.entries()) {
    const key = idempotencyKey && index ? `${idempotencyKey}:${index}` : idempotencyKey;
    // Buttons belong under the last part, where the customer will look.
    const last = index === parts.length - 1;
    result = await sendInstagram({
      ...message,
      text: part,
      idempotencyKey: key,
      ...(last ? { choices } : {}),
    });
  }
  // An empty reply reaches sendInstagram to be refused properly.
  return result ?? sendInstagram({ ...message, text, idempotencyKey });
}

async function sendInstagram({
  organizationId,
  conversationId,
  type = "text",
  text,
  choices,
  idempotencyKey = null,
}) {
  if (idempotencyKey) {
    const previous = await previousAttempt({ organizationId, idempotencyKey });
    if (previous) return previous;
  }
  if (type !== "text") throw new ValidationError("Only text can be sent on Instagram for now");
  const body = requireText(text);
  if (Buffer.byteLength(body) > INSTAGRAM_MAX_BYTES) {
    throw new ValidationError("Instagram messages must be at most 1000 characters");
  }

  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, organizationId },
    include: { contact: true, instagramAccount: true },
  });
  const account = conversation?.instagramAccount;
  if (account?.status !== "connected") {
    throw new ValidationError("Connect the Instagram account again before sending");
  }
  const lastInbound = await prisma.message.findFirst({
    where: { conversationId, direction: "inbound" },
    orderBy: { timestamp: "desc" },
  });
  if (!lastInbound || Date.now() - lastInbound.timestamp.getTime() > INSTAGRAM_WINDOW_MS) {
    throw new ValidationError(
      "Instagram only allows a reply within 24 hours of the person's last message",
    );
  }

  return record({
    organizationId,
    contact: conversation.contact,
    conversation,
    account: { channel: CHANNEL.INSTAGRAM, instagramAccountId: account.id },
    type,
    text: body,
    idempotencyKey,
    transmit: async () => {
      const response = await sendInstagramText({
        igUserId: account.igUserId,
        accessToken: decryptSecret(account.accessToken),
        to: conversation.contact.instagramId,
        text: body,
        quickReplies: normalizeChoices(choices, { titleMax: CHOICE_TITLE_MAX }),
      });
      return { externalMessageId: response.message_id, response };
    },
  });
}

function requireText(text) {
  const body = String(text ?? "").trim();
  if (!body) throw new ValidationError("Message text is required");
  if (body.length > 4096) throw new ValidationError("Message text must be at most 4096 characters");
  return body;
}

function requireMedia(media, type) {
  const source = media ?? {};
  const link = source.link ? String(source.link).trim() : null;
  const id = source.id ? String(source.id).trim() : null;
  if (!link && !id) {
    throw new ValidationError(`${type} requires a media link or a media id`);
  }
  return {
    link,
    id,
    caption: source.caption ? String(source.caption).slice(0, 1024) : null,
    filename: source.filename ? String(source.filename).slice(0, 240) : null,
  };
}

export function requireLocation(value) {
  const latitude = Number(value?.latitude ?? NaN);
  const longitude = Number(value?.longitude ?? NaN);
  if (!(Math.abs(latitude) <= 90) || !(Math.abs(longitude) <= 180)) {
    throw new ValidationError("A location needs a latitude and a longitude");
  }
  return {
    latitude,
    longitude,
    ...(value.name ? { name: String(value.name).slice(0, 200) } : {}),
    ...(value.address ? { address: String(value.address).slice(0, 300) } : {}),
  };
}

/** Instagram takes only text from us, so a photo or a pin becomes a link. */
function asInstagramText({ type, media, location, ...message }) {
  if (type === "location") {
    const { latitude, longitude, name, address } = requireLocation(location);
    const link = `https://www.google.com/maps?q=${latitude},${longitude}`;
    return { ...message, text: [name, address, link].filter(Boolean).join("\n") };
  }
  if (type === "image" && media?.link) {
    return { ...message, text: [media.caption, media.link].filter(Boolean).join("\n") };
  }
  return { ...message, ...(type ? { type } : {}), ...(media ? { media } : {}) };
}

/**
 * Send any supported message type through the one delivery path.
 *
 * @param {{
 *   organizationId: string,
 *   phoneNumberId: string,
 *   to?: string,
 *   contactId?: string, one of our contacts, instead of `to`
 *   type?: "text"|"image"|"document"|"audio"|"template"|"interactive"|"location",
 *   text?: string,
 *   previewUrl?: boolean,
 *   media?: { link?: string, id?: string, caption?: string, filename?: string },
 *   template?: { name: string, language?: string, components?: unknown[] },
 *   interactive?: object,
 * }} params
 */
export async function sendMessage(input) {
  const prepared = await withFormToken(input);
  const result = await sendPrepared(prepared);
  await recordFormSent(result.message);
  return result;
}

async function sendPrepared({
  organizationId,
  phoneNumberId,
  contactId = null,
  to,
  type = "text",
  text,
  previewUrl = false,
  media,
  template,
  interactive,
  location,
  idempotencyKey = null,
  maskAs = null,
}) {
  const recipient = String(to ?? "").trim();
  if (!recipient && !contactId) throw new ValidationError("Recipient (to) is required");

  switch (type) {
    case "text": {
      const body = requireText(text);
      return deliver({
        idempotencyKey,
        maskAs,
        organizationId,
        phoneNumberId,
        contactId,
        to: recipient,
        type,
        text: body,
        send: ({ accessToken, phoneNumberId: id, to: target, baseUrl, version }) =>
          sendWhatsAppText({
            phoneNumberId: id,
            accessToken,
            to: target,
            text: body,
            previewUrl,
            baseUrl,
            version,
          }),
      });
    }

    case "image":
    case "document": {
      const payload = requireMedia(media, type);
      return deliver({
        idempotencyKey,
        organizationId,
        phoneNumberId,
        contactId,
        to: recipient,
        type,
        text: payload.caption ?? undefined,
        media: payload,
        send: ({ accessToken, phoneNumberId: id, to: target, baseUrl, version }) =>
          type === "image"
            ? sendWhatsAppImage({
                phoneNumberId: id,
                accessToken,
                to: target,
                link: payload.link,
                id: payload.id,
                caption: payload.caption,
                baseUrl,
                version,
              })
            : sendWhatsAppDocument({
                phoneNumberId: id,
                accessToken,
                to: target,
                link: payload.link,
                id: payload.id,
                filename: payload.filename,
                caption: payload.caption,
                baseUrl,
                version,
              }),
      });
    }

    case "audio": {
      const { link, id } = requireMedia(media, type);
      const voice = media.voice === true;
      return deliver({
        idempotencyKey,
        organizationId,
        phoneNumberId,
        contactId,
        to: recipient,
        type,
        // What was said, for the inbox and the AI. WhatsApp sends only the sound.
        text: text ?? undefined,
        media: { link, id, voice },
        send: ({ accessToken, phoneNumberId: from, to: target, baseUrl, version }) =>
          sendWhatsAppAudio({ phoneNumberId: from, accessToken, to: target, link, id, voice, baseUrl, version }),
      });
    }

    case "template": {
      const name = String(template?.name ?? "").trim();
      if (!name) throw new ValidationError("template.name is required");
      const language = String(template?.language ?? "en_US").trim();
      const components = Array.isArray(template?.components) ? template.components : undefined;
      const stored = { name, language, components: components ?? null };

      return deliver({
        idempotencyKey,
        maskAs,
        organizationId,
        phoneNumberId,
        contactId,
        to: recipient,
        type,
        template: stored,
        send: ({ accessToken, phoneNumberId: id, to: target, baseUrl, version }) =>
          sendWhatsAppTemplate({
            phoneNumberId: id,
            accessToken,
            to: target,
            name,
            language,
            components,
            baseUrl,
            version,
          }),
      });
    }

    case "interactive": {
      if (!interactive || typeof interactive !== "object" || Array.isArray(interactive)) {
        throw new ValidationError("interactive must be an object");
      }
      return deliver({
        idempotencyKey,
        organizationId,
        phoneNumberId,
        contactId,
        to: recipient,
        type,
        text: typeof interactive.body?.text === "string" ? interactive.body.text : undefined,
        interactive,
        send: ({ accessToken, phoneNumberId: id, to: target, baseUrl, version }) =>
          sendWhatsAppInteractive({
            phoneNumberId: id,
            accessToken,
            to: target,
            interactive,
            baseUrl,
            version,
          }),
      });
    }

    case "location": {
      const place = requireLocation(location);
      return deliver({
        idempotencyKey,
        organizationId,
        phoneNumberId,
        contactId,
        to: recipient,
        type,
        location: place,
        send: ({ accessToken, phoneNumberId: id, to: target, baseUrl, version }) =>
          sendWhatsAppLocation({ phoneNumberId: id, accessToken, to: target, location: place, baseUrl, version }),
      });
    }

    default:
      throw new ValidationError(`type must be one of: ${MESSAGE_TYPES.join(", ")}`);
  }
}

/**
 * Reply within an existing conversation, on whichever channel it belongs to.
 * Callers that already hold a conversation use this rather than a phone number.
 */
export function sendToConversation({
  organizationId,
  conversation,
  contact,
  typedByPerson = false,
  essential = false,
  ...message
}) {
  // A person's own reply, a safety hand-off or an opt-out confirmation is never
  // held back by the plan's monthly allowance.
  const run = (task) => (typedByPerson || essential ? unmetered.run(true, task) : task());
  if (conversation.channel === CHANNEL.INSTAGRAM) {
    const written = asInstagramText(message);
    // A person can shorten their own message; a generated one is split.
    const send = typedByPerson || (written.type ?? "text") !== "text" ? sendInstagram : sendInstagramParts;
    return run(() => send({ ...written, organizationId, conversationId: conversation.id }));
  }
  if (!conversation.phoneNumberId) {
    throw new ValidationError("This chat's WhatsApp number was disconnected. You can read it, but not reply here.");
  }
  const { choices, ...rest } = message;
  const options = normalizeChoices(choices);
  const asButtons =
    options.length > 0 &&
    (rest.type ?? "text") === "text" &&
    typeof rest.text === "string" &&
    rest.text.trim() &&
    rest.text.length <= WHATSAPP_BODY_MAX;
  return run(() =>
    sendMessage({
      ...rest,
      ...(asButtons
        ? {
            type: "interactive",
            text: undefined,
            interactive: (options.length > MAX_BUTTONS ? whatsAppList : whatsAppButtons)(rest.text.trim(), options),
          }
        : {}),
      organizationId,
      phoneNumberId: conversation.phoneNumberId,
      contactId: contact.id,
    }),
  );
}

export function sendTextMessage({ organizationId, phoneNumberId, contactId, to, text, previewUrl, idempotencyKey }) {
  return sendMessage({ organizationId, phoneNumberId, contactId, to, type: "text", text, previewUrl, idempotencyKey });
}

export function sendTemplateMessage({
  organizationId,
  phoneNumberId,
  contactId,
  to,
  name,
  language,
  components,
  idempotencyKey,
}) {
  return sendMessage({
    idempotencyKey,
    organizationId,
    phoneNumberId,
    contactId,
    to,
    type: "template",
    template: { name, language, components },
  });
}

/**
 * Build the `components` array for sending a template that has a FLOW button.
 * The parameter goes on the button, not the body, which is the part most
 * hand-written payloads get wrong.
 */
export function buildFlowTemplateComponents({
  flowToken = "unused",
  flowActionData,
  buttonIndex = 0,
}) {
  return [
    {
      type: "button",
      sub_type: "flow",
      index: String(buttonIndex),
      parameters: [
        {
          type: "action",
          action: {
            ...(flowToken ? { flow_token: String(flowToken) } : {}),
            ...(flowActionData !== undefined && flowActionData !== null
              ? {
                  flow_action_data:
                    typeof flowActionData === "string"
                      ? JSON.parse(flowActionData)
                      : flowActionData,
                }
              : {}),
          },
        },
      ],
    },
  ];
}

/**
 * Send a Flow through a template. This is the path a Meta test number can use:
 * test numbers only accept template messages outside a customer service window.
 */
export function sendFlowTemplateMessage({
  organizationId,
  phoneNumberId,
  contactId,
  to,
  name,
  language = "en_US",
  flowToken = "unused",
  flowActionData,
  buttonIndex = 0,
  idempotencyKey,
}) {
  return sendMessage({
    idempotencyKey,
    organizationId,
    phoneNumberId,
    contactId,
    to,
    type: "template",
    template: {
      name,
      language,
      components: buildFlowTemplateComponents({ flowToken, flowActionData, buttonIndex }),
    },
  });
}

/**
 * Send an interactive Flow message (open the Flow from a CTA). Only works inside
 * the 24-hour customer service window; business-initiated sends must use
 * `sendFlowTemplateMessage`.
 */
export function sendFlowMessage({
  organizationId,
  phoneNumberId,
  contactId,
  to,
  flowId,
  flowName,
  flowCta = "Open",
  flowToken = "unused",
  flowAction = "navigate",
  flowActionPayload,
  mode = "published",
  headerText,
  bodyText,
  footerText,
  idempotencyKey,
}) {
  if (!flowId && !flowName) {
    throw new ValidationError("flowId or flowName is required");
  }

  const interactive = {
    type: "flow",
    ...(headerText ? { header: { type: "text", text: String(headerText) } } : {}),
    ...(bodyText ? { body: { text: String(bodyText) } } : {}),
    ...(footerText ? { footer: { text: String(footerText) } } : {}),
    action: {
      name: "flow",
      parameters: {
        flow_message_version: "3",
        flow_cta: String(flowCta),
        flow_token: String(flowToken),
        mode,
        ...(flowId ? { flow_id: String(flowId) } : { flow_name: String(flowName) }),
        flow_action: flowAction,
        ...(flowActionPayload
          ? {
              flow_action_payload:
                typeof flowActionPayload === "string"
                  ? JSON.parse(flowActionPayload)
                  : flowActionPayload,
            }
          : {}),
      },
    },
  };

  return sendMessage({
    idempotencyKey,
    organizationId,
    phoneNumberId,
    contactId,
    to,
    type: "interactive",
    interactive,
  });
}

