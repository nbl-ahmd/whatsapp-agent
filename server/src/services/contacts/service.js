import { NotFoundError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { normalizeWaId, resolveWhatsAppContact } from "./identity.js";

export { normalizeWaId };

/**
 * Find or create a WhatsApp contact within a tenant, by phone number, by
 * WhatsApp's own user id, or both. Called once per inbound message (idempotent)
 * and before outbound sends. Refuses to work without any id, because everyone
 * without one would become the same contact.
 */
export async function upsertContact({ organizationId, waId, whatsappUserId, profileName, name }) {
  return resolveWhatsAppContact({
    organizationId,
    // Meta identifies people by digits only; a typed "+91 89..." must match them.
    waId: normalizeWaId(waId) || null,
    whatsappUserId: whatsappUserId || null,
    seen: { ...(profileName ? { profileName } : {}), lastSeenAt: new Date() },
    name: name ?? profileName,
  });
}

/** People known on Instagram have no WhatsApp number, so `waId` stays empty. */
export function upsertInstagramContact({ organizationId, instagramId, profileName }) {
  return prisma.contact.upsert({
    where: { organizationId_instagramId: { organizationId, instagramId } },
    update: { ...(profileName ? { profileName } : {}), lastSeenAt: new Date() },
    create: {
      organizationId,
      instagramId,
      name: profileName ?? "Instagram user",
      profileName: profileName ?? undefined,
      lastSeenAt: new Date(),
    },
  });
}

export function getContact({ organizationId, contactId }) {
  return prisma.contact.findFirst({ where: { id: contactId, organizationId } });
}

/** Contact plus the thread history the contact page shows. */
export async function getContactDetail({ organizationId, contactId }) {
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, organizationId },
    include: {
      conversations: {
        orderBy: [{ lastMessageAt: "desc" }],
        include: { phoneNumber: { select: { id: true, displayPhoneNumber: true } } },
        take: 20,
      },
    },
  });

  if (!contact) throw new NotFoundError("Contact not found");
  return contact;
}

export async function listContacts({ organizationId, search = null, tag = null, take = 100 }) {
  const where = { organizationId };
  if (tag) where.tags = { has: tag };
  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { profileName: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
      { waId: { contains: search } },
    ];
  }

  return prisma.contact.findMany({
    where,
    orderBy: [{ lastSeenAt: "desc" }, { createdAt: "desc" }],
    take,
    include: {
      _count: { select: { conversations: true, messages: true } },
    },
  });
}

export async function updateContact({ organizationId, contactId, data }) {
  const contact = await getContact({ organizationId, contactId });
  if (!contact) throw new NotFoundError("Contact not found");

  return prisma.contact.update({
    where: { id: contact.id },
    data: {
      name: data.name === undefined ? undefined : data.name,
      email: data.email === undefined ? undefined : data.email,
      locale: data.locale === undefined ? undefined : data.locale,
      attributes: data.attributes === undefined ? undefined : data.attributes,
      tags: data.tags === undefined ? undefined : data.tags,
    },
  });
}

export async function addContactTag({ organizationId, contactId, tag }) {
  const contact = await getContact({ organizationId, contactId });
  if (!contact) throw new NotFoundError("Contact not found");
  if (contact.tags.includes(tag)) return contact;

  return prisma.contact.update({
    where: { id: contact.id },
    data: { tags: { push: tag } },
  });
}

export async function removeContactTag({ organizationId, contactId, tag }) {
  const contact = await getContact({ organizationId, contactId });
  if (!contact) throw new NotFoundError("Contact not found");

  return prisma.contact.update({
    where: { id: contact.id },
    data: { tags: contact.tags.filter((value) => value !== tag) },
  });
}

/** Distinct tags in use, for filters and tag pickers. */
export async function listContactTags({ organizationId }) {
  const rows = await prisma.contact.findMany({
    where: { organizationId },
    select: { tags: true },
  });

  return {
    tags: [...new Set(rows.flatMap((row) => row.tags))].sort((a, b) => a.localeCompare(b)),
  };
}
