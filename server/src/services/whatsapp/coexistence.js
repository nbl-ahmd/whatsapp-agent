import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { QUEUE_TOPIC } from "../../lib/constants.js";
import { queue } from "../../lib/queue.js";
import { normalizeWaId, upsertContact } from "../contacts/service.js";
import { answeredOnPhone, findOrCreateConversation } from "../conversations/service.js";
import { getAccountMetaConfig } from "../settings/index.js";
import {
  extractBusinessAppChanges,
  normalizeEcho,
  normalizeHistory,
  normalizePhoneContact,
} from "../webhooks/normalize.js";
import { resolveAccessTokenForAccount } from "./credentials.js";
import { tellTeam } from "./lifecycle.js";
import { requestBusinessAppData } from "./meta-client.js";

/**
 * A number that is connected here and still used in the WhatsApp Business app.
 *
 * The owner can answer from their phone at any time. Meta tells us when they do,
 * and that counts as taking the chat over, so the AI and the owner never both answer.
 */

const describe = ({ text, media, type }) => text ?? media?.caption ?? media?.filename ?? `[${type}]`;

/** Save what the owner typed on their phone, and leave the chat to them. */
export async function recordPhoneReply({ phoneNumber, echo }) {
  const message = normalizeEcho(echo);
  if (!message?.waId) return false;
  const { organizationId } = phoneNumber;
  const contact = await upsertContact({ organizationId, waId: message.waId, phone: message.waId });
  const { conversation } = await findOrCreateConversation({
    organizationId,
    contactId: contact.id,
    phoneNumberId: phoneNumber.id,
  });
  // First: the AI checks this right before it sends, so stopping it cannot wait.
  await answeredOnPhone({ conversation, preview: describe(message), at: message.timestamp });
  try {
    const { waId: _waId, media, location, ...data } = message;
    await prisma.message.create({
      data: {
        ...data,
        media: media ?? undefined,
        location: location ?? undefined,
        organizationId,
        contactId: contact.id,
        conversationId: conversation.id,
        phoneNumberId: phoneNumber.id,
        direction: "outbound",
        status: "sent",
        sentAt: message.timestamp,
        origin: "phone",
      },
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }
  return true;
}

/** Names from the phone's address book. A name someone set here is kept. */
export async function importPhoneContacts({ phoneNumber, contacts }) {
  const { organizationId } = phoneNumber;
  const people = new Map();
  for (const entry of contacts) {
    const person = normalizePhoneContact(entry);
    const waId = normalizeWaId(person?.waId);
    if (waId) people.set(waId, person.name);
  }
  if (!people.size) return 0;
  await prisma.contact.createMany({
    data: [...people].map(([waId, name]) => ({ organizationId, waId, phone: waId, name })),
    skipDuplicates: true,
  });
  for (const [waId, name] of people) {
    if (name) await prisma.contact.updateMany({ where: { organizationId, waId, name: null }, data: { name } });
  }
  return people.size;
}

export function enqueueHistory({ phoneNumber, eventId }) {
  return queue.enqueue(
    QUEUE_TOPIC.WHATSAPP_HISTORY,
    { organizationId: phoneNumber.organizationId, phoneNumberId: phoneNumber.id, eventId },
    { dedupeKey: `history:${eventId}:${phoneNumber.id}` },
  );
}

/**
 * Save old chats from the stored webhook. Nothing here counts as a new message: no
 * automation, no AI, no unread badge. Running it twice changes nothing.
 */
export async function importHistory({ organizationId, phoneNumberId, eventId }) {
  const [event, phoneNumber] = await Promise.all([
    prisma.webhookEvent.findUnique({ where: { id: eventId } }),
    prisma.whatsAppPhoneNumber.findFirst({ where: { id: phoneNumberId, organizationId } }),
  ]);
  if (!event || !phoneNumber) return;

  const batches = extractBusinessAppChanges(event.payload)
    .filter((change) => String(change.phoneNumberId) === phoneNumber.phoneNumberId)
    .flatMap((change) => change.value.history ?? [])
    .map(normalizeHistory);

  for (const { waId, messages } of batches.flatMap((batch) => batch.threads)) {
    const contact = await upsertContact({ organizationId, waId, phone: waId });
    const { conversation } = await findOrCreateConversation({
      organizationId,
      contactId: contact.id,
      phoneNumberId: phoneNumber.id,
    });
    await prisma.message.createMany({
      data: messages.map(({ media, ...message }) => ({
        ...message,
        media: media ?? undefined,
        createdAt: message.timestamp,
        sentAt: message.direction === "outbound" ? message.timestamp : null,
        organizationId,
        contactId: contact.id,
        conversationId: conversation.id,
        phoneNumberId: phoneNumber.id,
        origin: "history",
      })),
      skipDuplicates: true,
    });
    const newest = messages.reduce((a, b) => (b.timestamp > a.timestamp ? b : a));
    // Batches arrive in any order, and a live message may have come in between.
    await prisma.conversation.updateMany({
      where: { id: conversation.id, OR: [{ lastMessageAt: null }, { lastMessageAt: { lt: newest.timestamp } }] },
      data: { lastMessageAt: newest.timestamp, lastMessagePreview: describe(newest).slice(0, 160) },
    });
  }

  const declined = batches.some((batch) => batch.declined);
  if (declined || batches.some((batch) => batch.progress >= 100)) {
    await recordAudit({
      organizationId,
      actorType: "system",
      action: declined ? "whatsapp.history.declined" : "whatsapp.history.imported",
      entityType: "WhatsAppPhoneNumber",
      entityId: phoneNumber.id,
    });
  }
}

/** Queue the request for contacts and old chats. Meta allows it only in the first 24 hours. */
export async function requestSync(account) {
  const numbers = await prisma.whatsAppPhoneNumber.findMany({
    where: { whatsappAccountId: account.id, onBusinessApp: true, historyRequestedAt: null },
    select: { id: true, organizationId: true },
  });
  for (const { id, organizationId } of numbers) {
    await queue.enqueue(QUEUE_TOPIC.WHATSAPP_SYNC, { organizationId, phoneNumberId: id });
  }
}

const SYNCS = [
  ["smb_app_state_sync", "contactsRequestedAt"],
  ["history", "historyRequestedAt"],
];

export async function syncBusinessApp({ organizationId, phoneNumberId }) {
  const where = { id: phoneNumberId, organizationId, onBusinessApp: true };
  const number = await prisma.whatsAppPhoneNumber.findFirst({ where, include: { whatsappAccount: true } });
  if (!number) return;
  const config = await getAccountMetaConfig({ organizationId, account: number.whatsappAccount });
  const options = {
    accessToken: await resolveAccessTokenForAccount(number.whatsappAccount),
    baseUrl: config.graphApiBaseUrl,
    version: config.graphApiVersion,
  };
  for (const [type, field] of SYNCS) {
    // Claimed before asking, because Meta answers a second request with an error.
    const { count } = await prisma.whatsAppPhoneNumber.updateMany({
      where: { ...where, [field]: null },
      data: { [field]: new Date() },
    });
    if (!count) continue;
    try {
      await requestBusinessAppData(number.phoneNumberId, type, options);
    } catch (error) {
      await prisma.whatsAppPhoneNumber.updateMany({ where, data: { [field]: null } });
      throw error;
    }
  }
}

export async function syncFailed({ organizationId, phoneNumberId }) {
  await tellTeam({
    organizationId,
    subject: "Your old WhatsApp chats could not be copied",
    text: "New messages arrive as normal. To copy the old chats too, disconnect the number in the WhatsApp Business app and connect it again here.",
    key: `sync:${phoneNumberId}`,
  });
}
