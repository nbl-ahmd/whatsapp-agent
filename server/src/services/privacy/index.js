import { prisma } from "../../db/prisma.js";

/**
 * Permanent deletion on request, as the public data deletion page promises.
 * Raw webhook events, job payloads and the audit trail do not cascade from the
 * records they mention, so they are removed here.
 */

export async function deleteOrganizationData({ organizationId }) {
  return prisma.$transaction(async (tx) => {
    const where = { organizationId };
    const webhookEvents = await tx.webhookEvent.deleteMany({ where });
    // What the operator did for this business is logged without it, by its id.
    const auditLogs = await tx.auditLog.deleteMany({ where: { OR: [where, { entityId: organizationId }] } });
    await tx.organization.delete({ where: { id: organizationId } });
    return { webhookEvents: webhookEvents.count, auditLogs: auditLogs.count };
  });
}

/** Contacts a person means by a phone number, a WhatsApp user id, an Instagram username or id. */
export function findContacts({ value, organizationId }) {
  const text = String(value).trim();
  const digits = text.replace(/[\s()+-]/g, "");
  const or = [{ instagramId: text }, { whatsappUserId: text }, { profileName: { equals: `@${text.replace(/^@/, "")}`, mode: "insensitive" } }];
  if (/^\d{6,}$/.test(digits)) or.push({ waId: digits }, { phone: digits }, { phone: `+${digits}` });
  return prisma.contact.findMany({
    where: { ...(organizationId ? { organizationId } : {}), OR: or },
    include: { organization: { select: { name: true, slug: true } }, _count: { select: { messages: true } } },
  });
}

export async function deleteContactData({ organizationId, contactId }) {
  return prisma.$transaction(async (tx) => {
    const contact = await tx.contact.findFirstOrThrow({
      where: { id: contactId, organizationId },
      include: { conversations: { select: { id: true } } },
    });
    // Ids are matched with their quotes, so a short id cannot match a longer one.
    const patterns = [contact.waId, contact.whatsappUserId, contact.instagramId, contact.id]
      .filter(Boolean)
      .map((id) => `%"${id}"%`);

    const webhookEvents = await tx.$executeRaw`
      DELETE FROM "WebhookEvent" WHERE "organizationId" = ${organizationId} AND "payload"::text LIKE ANY (${patterns})`;
    await tx.$executeRaw`
      DELETE FROM "Job" WHERE "organizationId" = ${organizationId} AND "payload"::text LIKE ANY (${patterns})`;
    await tx.$executeRaw`
      DELETE FROM "AutomationRun" WHERE "organizationId" = ${organizationId}
        AND ("contactId" = ${contact.id} OR "triggerPayload"::text LIKE ANY (${patterns}))`;
    await tx.auditLog.deleteMany({
      where: {
        organizationId,
        entityId: { in: [contact.id, ...contact.conversations.map(({ id }) => id)] },
      },
    });
    if (contact.waId) await tx.otpCode.deleteMany({ where: { organizationId, waId: contact.waId } });
    // Conversations, messages, reminders and campaign entries go with it.
    await tx.contact.delete({ where: { id: contact.id } });
    return { webhookEvents };
  });
}
