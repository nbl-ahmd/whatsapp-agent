import { prisma } from "../../db/prisma.js";
import { CONVERSATION_MODE, CONVERSATION_STATUS } from "../../lib/constants.js";
import { appUrl, emailEnabled, sendEmail } from "../email/index.js";
import { customerName } from "./service.js";

/**
 * The email about a chat the AI handed over that nobody answered. The alerts in
 * the app only reach someone who has it open.
 */

// Resend forgets a key after 24 hours. Past this, a retry could be a second email.
const TOO_OLD_MS = 20 * 60 * 60_000;
const MAX_RECIPIENTS = 50;

const oneLine = (value, max) => String(value).replace(/\s+/g, " ").trim().slice(0, max);

/** On until somebody switches it off. */
export const waitingEmailsOn = (settings) => settings?.waitingEmails !== false;

/**
 * An inbox reply clears the hand-off note only after it was sent, and the
 * WhatsApp page never does. What the system sends has a key of its own kind.
 */
function personReplied({ organizationId, conversationId, at }) {
  return prisma.message.count({
    where: {
      organizationId,
      conversationId,
      direction: "outbound",
      status: { not: "failed" },
      timestamp: { gte: new Date(at) },
      OR: [{ idempotencyKey: null }, { idempotencyKey: { startsWith: "client:" } }],
    },
  });
}

/** Queue handler: a hand-off is a few minutes old. Throws to be tried again. */
export async function emailAboutWaiting({ organizationId, conversationId, at }) {
  if (!emailEnabled() || Date.now() - Date.parse(at) > TOO_OLD_MS) return;

  const chat = await prisma.conversation.findFirst({
    where: {
      id: conversationId,
      organizationId,
      mode: CONVERSATION_MODE.HUMAN,
      status: { not: CONVERSATION_STATUS.CLOSED },
    },
    include: { contact: true, organization: { select: { settings: true } } },
  });
  const handoff = chat?.variables?.handoff;
  // Another time means another hand-off, which has its own job.
  if (handoff?.at !== at || !waitingEmailsOn(chat.organization.settings)) return;
  if (await personReplied({ organizationId, conversationId, at })) return;

  const team = await prisma.user.findMany({
    where: { organizationId, isActive: true },
    select: { email: true },
    orderBy: { id: "asc" },
  });
  const name = oneLine(customerName(chat.contact), 80);
  const text = [
    `${name} is waiting for a person. The AI has stepped aside, and nobody has answered in the inbox yet.`,
    "",
    `Reason: ${oneLine(handoff.reason, 200)}`,
    "",
    "Open the chat to reply:",
    `${appUrl()}/inbox?chat=${chat.id}`,
    "",
    "An admin can switch these emails off in Settings.",
  ].join("\n");

  for (let start = 0; start < team.length; start += MAX_RECIPIENTS) {
    await sendEmail({
      to: team.slice(start, start + MAX_RECIPIENTS).map(({ email }) => email),
      subject: `${name} is waiting for a reply`,
      text,
      idempotencyKey: `waiting-email:${chat.id}:${at}:${start}`,
    });
  }
}
