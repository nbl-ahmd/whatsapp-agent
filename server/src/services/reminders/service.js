import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { QUEUE_TOPIC } from "../../lib/constants.js";
import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { queue } from "../../lib/queue.js";
import { futureDate } from "../../lib/schedule.js";
import { asEnum, asString } from "../../lib/validate.js";
import { whatsAppAddress } from "../contacts/identity.js";
import { sendTemplateMessage, sendTextMessage } from "../messages/outbound.js";

/**
 * Reminders: one message to one contact at a chosen time.
 *
 * WhatsApp allows ordinary text only within 24 hours of the contact's last
 * message; after that only a template can be sent.
 */

const WINDOW_MS = 24 * 60 * 60_000;

export function listReminders({ organizationId, contactId }) {
  return prisma.reminder.findMany({
    where: { organizationId, contactId },
    orderBy: { sendAt: "desc" },
    take: 20,
  });
}

function enqueue(reminder) {
  return queue.enqueue(
    QUEUE_TOPIC.REMINDER_SEND,
    { organizationId: reminder.organizationId, reminderId: reminder.id },
    { dedupeKey: `reminder:${reminder.id}`, runAt: reminder.sendAt },
  );
}

export async function createReminder({ organizationId, contactId, data, userId = null, req = null }) {
  const [contact, phoneNumber] = await Promise.all([
    prisma.contact.findFirst({ where: { id: contactId, organizationId } }),
    prisma.whatsAppPhoneNumber.findFirst({
      where: { organizationId, phoneNumberId: String(data.phoneNumberId ?? "") },
    }),
  ]);
  if (!contact) throw new NotFoundError("Contact not found");
  if (!whatsAppAddress(contact)) throw new ValidationError("This contact has no WhatsApp number");
  if (!phoneNumber) throw new ValidationError("Choose one of your connected numbers");

  const type = asEnum(data.type, "type", ["text", "template"], { fallback: "text" });
  const reminder = await prisma.reminder.create({
    data: {
      organizationId,
      contactId: contact.id,
      phoneNumberId: phoneNumber.phoneNumberId,
      type,
      sendAt: futureDate(data.sendAt),
      ...(type === "text"
        ? { text: asString(data.text, "text", { required: true, max: 4096 }) }
        : {
            templateName: asString(data.templateName, "templateName", { required: true, max: 512 }),
            language: asString(data.language, "language", { max: 16 }) ?? "en_US",
          }),
    },
  });
  await recordAudit({
    organizationId,
    userId,
    action: "reminder.created",
    entityType: "Reminder",
    entityId: reminder.id,
    req,
  });
  await enqueue(reminder);
  return reminder;
}

export async function cancelReminder({ organizationId, reminderId }) {
  const { count } = await prisma.reminder.updateMany({
    where: { id: reminderId, organizationId, status: "scheduled" },
    data: { status: "cancelled" },
  });
  if (!count) throw new ConflictError("This reminder can no longer be cancelled");
}

/** Queue handler: a reminder has come due. */
export async function sendReminder({ organizationId, reminderId }) {
  const reminder = await prisma.reminder.findFirst({
    where: { id: reminderId, organizationId, status: "scheduled" },
    include: { contact: true },
  });
  if (!reminder) return;

  const finish = (status, error = null) =>
    prisma.reminder.update({ where: { id: reminder.id }, data: { status, error } });

  if (reminder.type === "text") {
    const recent = await prisma.message.count({
      where: {
        organizationId,
        contactId: reminder.contactId,
        direction: "inbound",
        timestamp: { gt: new Date(Date.now() - WINDOW_MS) },
      },
    });
    if (!recent) return finish("skipped", "Outside the 24-hour window; use a template");
  }

  const target = {
    organizationId,
    phoneNumberId: reminder.phoneNumberId,
    contactId: reminder.contactId,
    idempotencyKey: `reminder:${reminder.id}`,
  };
  try {
    if (reminder.type === "text") await sendTextMessage({ ...target, text: reminder.text });
    else {
      await sendTemplateMessage({
        ...target,
        name: reminder.templateName,
        language: reminder.language,
      });
    }
  } catch (error) {
    return finish("failed", String(error.message).slice(0, 500));
  }
  return finish("sent");
}

/** Re-queue anything a restart left unqueued; the job key prevents duplicates. */
export async function resumeReminders() {
  const waiting = await prisma.reminder.findMany({ where: { status: "scheduled" } });
  for (const reminder of waiting) await enqueue(reminder);
}
