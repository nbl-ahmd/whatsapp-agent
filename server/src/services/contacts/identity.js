import { prisma } from "../../db/prisma.js";
import { CONVERSATION_MODE, CONVERSATION_STATUS } from "../../lib/constants.js";
import { ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";

/**
 * Who a WhatsApp customer is.
 *
 * Someone can be known by a phone number (`waId`), by WhatsApp's own id for them
 * (`whatsappUserId`), or by both. WhatsApp leaves the number out for people with
 * a username. The user id stays the same until they change number, so:
 *
 * - the user id decides, and a number only fills in what is missing;
 * - one number with two different user ids is two people: numbers get reused;
 * - two contacts become one only when one event names both, and nothing disagrees.
 *
 * Everything here stays inside one organization.
 */

/** WhatsApp numbers are bare digits; people type "+91 98…" with spaces. */
export const normalizeWaId = (value) => String(value ?? "").replace(/[\s()+-]/g, "");

/** Where to write to this contact. The number comes first, as Meta advises. */
export const whatsAppAddress = (contact) => contact.waId || contact.whatsappUserId || null;

async function findBoth(db, { organizationId, waId, whatsappUserId }) {
  const byUser = whatsappUserId
    ? await db.contact.findUnique({ where: { organizationId_whatsappUserId: { organizationId, whatsappUserId } } })
    : null;
  const byPhone = waId
    ? await db.contact.findUnique({ where: { organizationId_waId: { organizationId, waId } } })
    : null;
  return { byUser, byPhone };
}

/** The contact, when these ids teach us nothing new about anyone. */
function alreadyKnown({ byUser, byPhone }, { waId, whatsappUserId }) {
  if (byUser) return waId && !byUser.waId ? null : byUser;
  return whatsappUserId ? null : byPhone;
}

/** Changes to who is who happen one at a time within an organization. */
function exclusively(organizationId, task) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`contacts:${organizationId}`}))`;
      return task(tx);
    },
    { maxWait: 10_000, timeout: 20_000 },
  );
}

export async function resolveWhatsAppContact({ organizationId, waId, whatsappUserId, seen = {}, name }) {
  const ids = { organizationId, waId, whatsappUserId };
  if (!waId && !whatsappUserId) throw new ValidationError("A phone number or a WhatsApp user id is required");

  const known = alreadyKnown(await findBoth(prisma, ids), ids);
  if (known) return prisma.contact.update({ where: { id: known.id }, data: seen });

  return exclusively(organizationId, async (tx) => {
    const { id } = await settle(tx, ids, name);
    return tx.contact.update({ where: { id }, data: seen });
  });
}

/** Find, link, join or create. Runs under the lock. */
async function settle(tx, ids, name) {
  const { organizationId, waId, whatsappUserId } = ids;
  const found = await findBoth(tx, ids);
  const known = alreadyKnown(found, ids);
  if (known) return known;
  const { byUser, byPhone } = found;

  if (byUser) {
    if (byPhone && !byPhone.whatsappUserId) return join(tx, { keep: byPhone, drop: byUser });
    if (byPhone) return passPhoneOn(tx, { from: byPhone, to: byUser });
    return tx.contact.update({ where: { id: byUser.id }, data: { waId, phone: waId } });
  }
  if (byPhone && !byPhone.whatsappUserId) {
    return tx.contact.update({ where: { id: byPhone.id }, data: { whatsappUserId } });
  }

  const create = (phone) =>
    tx.contact.create({
      data: { organizationId, waId: phone, phone, whatsappUserId, name: name ?? undefined },
    });
  if (!byPhone) return create(waId);
  return passPhoneOn(tx, { from: byPhone, to: await create(null) });
}

/** The number now belongs to someone else. The chats stay with whoever had them. */
async function passPhoneOn(tx, { from, to }) {
  logger.warn("A phone number moved to another WhatsApp user", { from: from.id, to: to.id });
  await tx.contact.update({ where: { id: from.id }, data: { waId: null, phone: null } });
  // "Stop" was said from this number, so it holds until its owner says otherwise.
  const stopped = from.optedOutAt && !to.optedOutAt && !(to.optedInAt > from.optedOutAt);
  return tx.contact.update({
    where: { id: to.id },
    data: {
      waId: from.waId,
      phone: from.waId,
      ...(stopped ? { optedOutAt: from.optedOutAt, optedInAt: null } : {}),
    },
  });
}

/**
 * A delivery report names the person we wrote to. Fills in the id we lack, and
 * only for the contact the message was really sent to.
 */
export async function linkWhatsAppIds({ organizationId, contactId, waId: rawWaId, whatsappUserId }) {
  const waId = normalizeWaId(rawWaId);
  if (!waId || !whatsappUserId) return;
  const contact = await prisma.contact.findFirst({ where: { id: contactId, organizationId } });
  if (!contact || (contact.waId && contact.whatsappUserId)) return;
  if (contact.waId !== waId && contact.whatsappUserId !== whatsappUserId) return;
  await exclusively(organizationId, (tx) => settle(tx, { organizationId, waId, whatsappUserId }));
}

/**
 * WhatsApp says someone changed number, which also changes their user id. Their
 * chats follow them, and the old number is free for its next owner.
 */
export async function changeWhatsAppIdentity({ organizationId, previous, next }) {
  const { whatsappUserId } = next;
  if (!whatsappUserId) return null;
  const waId = normalizeWaId(next.waId) || null;

  return exclusively(organizationId, async (tx) => {
    const before = await findBoth(tx, {
      organizationId,
      waId: normalizeWaId(previous.waId),
      whatsappUserId: previous.whatsappUserId,
    });
    // A number already linked to some other user id is not this person.
    const samePhone = before.byPhone?.whatsappUserId && previous.whatsappUserId ? null : before.byPhone;
    let contact = before.byUser ?? samePhone;
    if (!contact) return null;

    const after = await findBoth(tx, { organizationId, waId, whatsappUserId });
    if (after.byUser && after.byUser.id !== contact.id) {
      // They wrote from the new number before this notice came.
      contact = await join(tx, { keep: after.byUser, drop: contact });
    } else {
      contact = await tx.contact.update({
        where: { id: contact.id },
        data: { whatsappUserId, ...(contact.waId === waId ? {} : { waId: null, phone: null }) },
      });
    }
    if (!waId || contact.waId) return contact;

    // Chats already under the new number are its former owner's, so never joined.
    const owner = await tx.contact.findUnique({ where: { organizationId_waId: { organizationId, waId } } });
    if (owner) return passPhoneOn(tx, { from: owner, to: contact });
    return tx.contact.update({ where: { id: contact.id }, data: { waId, phone: waId } });
  });
}

const asObject = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

/** Two contacts turned out to be one person. Everything of `drop` moves to `keep`. */
async function join(tx, { keep: kept, drop: dropped }) {
  // Nobody can save anything for either one until this is done: what arrived
  // while the removed contact was being emptied would be deleted with it.
  await tx.$queryRaw`SELECT 1 FROM "Contact" WHERE "id" IN (${kept.id}, ${dropped.id}) ORDER BY "id" FOR UPDATE`;
  const keep = await tx.contact.findUniqueOrThrow({ where: { id: kept.id } });
  const drop = await tx.contact.findUniqueOrThrow({ where: { id: dropped.id } });
  const { organizationId } = keep;
  const move = { where: { contactId: drop.id }, data: { contactId: keep.id } };

  await tx.conversation.updateMany(move);
  await tx.message.updateMany(move);
  await tx.automationRun.updateMany(move);
  await tx.reminder.updateMany(move);
  await tx.booking.updateMany(move);
  await tx.flowSubmission.updateMany(move);
  await tx.adClick.updateMany(move);
  // A campaign lists each contact once.
  const listed = await tx.campaignRecipient.findMany({ where: { contactId: keep.id }, select: { campaignId: true } });
  await tx.campaignRecipient.deleteMany({
    where: { contactId: drop.id, campaignId: { in: listed.map(({ campaignId }) => campaignId) } },
  });
  await tx.campaignRecipient.updateMany(move);
  await repoint(tx, { organizationId, field: "contactId", from: drop.id, to: keep.id });
  await joinOpenChats(tx, keep);
  await tx.contact.delete({ where: { id: drop.id } });

  const optedOutAt = keep.optedOutAt ?? drop.optedOutAt;
  logger.info("Two contacts were the same person and are now one", { kept: keep.id, removed: drop.id });
  return tx.contact.update({
    where: { id: keep.id },
    data: {
      whatsappUserId: keep.whatsappUserId ?? drop.whatsappUserId,
      name: keep.name ?? drop.name,
      profileName: keep.profileName ?? drop.profileName,
      email: keep.email ?? drop.email,
      locale: keep.locale ?? drop.locale,
      tags: [...new Set([...keep.tags, ...drop.tags])],
      attributes: { ...asObject(drop.attributes), ...asObject(keep.attributes) },
      optedOutAt,
      optedInAt: optedOutAt ? null : (keep.optedInAt ?? drop.optedInAt),
    },
  });
}

/** One open chat per number, so the AI cannot answer in one while a person has the other. */
async function joinOpenChats(tx, { id: contactId, organizationId }) {
  const open = await tx.conversation.findMany({
    where: { organizationId, contactId, phoneNumberId: { not: null }, status: { not: CONVERSATION_STATUS.CLOSED } },
    orderBy: { createdAt: "desc" },
  });
  const newest = new Map();
  for (const chat of open) {
    const kept = newest.get(chat.phoneNumberId);
    if (!kept) {
      newest.set(chat.phoneNumberId, chat);
      continue;
    }
    const move = { where: { conversationId: chat.id }, data: { conversationId: kept.id } };
    await tx.message.updateMany(move);
    await tx.automationRun.updateMany(move);
    await tx.booking.updateMany(move);
    await tx.flowSubmission.updateMany(move);
    await repoint(tx, { organizationId, field: "conversationId", from: chat.id, to: kept.id });

    // Whoever took a chat over, or paused it, still has it. Their hand-off note comes along.
    const taken = kept.mode === CONVERSATION_MODE.AI && chat.mode !== CONVERSATION_MODE.AI;
    const { handoff, ...variables } = asObject(chat.variables);
    const latest = chat.lastMessageAt > kept.lastMessageAt ? chat : kept;
    newest.set(
      chat.phoneNumberId,
      await tx.conversation.update({
        where: { id: kept.id },
        data: {
          ...(taken ? { mode: chat.mode, status: chat.status } : {}),
          assignedUserId: kept.assignedUserId ?? chat.assignedUserId,
          unreadCount: kept.unreadCount + chat.unreadCount,
          lastMessageAt: latest.lastMessageAt,
          lastMessagePreview: latest.lastMessagePreview,
          variables: { ...variables, ...(taken && handoff ? { handoff } : {}), ...asObject(kept.variables) },
        },
      }),
    );
    await tx.conversation.delete({ where: { id: chat.id } });
  }
}

/** Waiting jobs and the audit trail name records by id, without a foreign key. */
async function repoint(tx, { organizationId, field, from, to }) {
  await tx.$executeRaw`
    UPDATE "Job" SET "payload" = jsonb_set("payload", ARRAY[${field}], to_jsonb(${to}::text))
    WHERE "organizationId" = ${organizationId} AND "payload"->>${field} = ${from}`;
  await tx.auditLog.updateMany({ where: { organizationId, entityId: from }, data: { entityId: to } });
}
