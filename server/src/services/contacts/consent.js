import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { NotFoundError, ValidationError } from "../../lib/errors.js";

/**
 * Opt-in / opt-out. A contact opts out by sending one of these words on its own,
 * so "please stop by tomorrow" is never mistaken for a request.
 */
const OPT_OUT_WORDS = new Set(["stop", "stop all", "unsubscribe", "opt out", "optout"]);
const OPT_IN_WORDS = new Set(["start", "unstop", "subscribe", "opt in", "optin"]);

export const CONSENT_REPLY = Object.freeze({
  out: "You're unsubscribed and won't receive promotional messages. Reply START to subscribe again.",
  in: "You're subscribed again. Reply STOP to unsubscribe.",
});

export function consentKeyword(text) {
  const word = String(text ?? "").trim().toLowerCase().replace(/[.!]+$/, "");
  if (OPT_OUT_WORDS.has(word)) return "out";
  if (OPT_IN_WORDS.has(word)) return "in";
  return null;
}

export async function setConsent({ organizationId, contactId, optedIn, source, userId = null, req = null }) {
  if (typeof optedIn !== "boolean") throw new ValidationError("optedIn must be true or false");
  const now = new Date();
  const { count } = await prisma.contact.updateMany({
    where: { id: contactId, organizationId },
    data: optedIn ? { optedInAt: now, optedOutAt: null } : { optedInAt: null, optedOutAt: now },
  });
  if (!count) throw new NotFoundError("Contact not found");

  await recordAudit({
    organizationId,
    userId,
    actorType: userId ? "user" : "system",
    action: optedIn ? "contact.opted_in" : "contact.opted_out",
    entityType: "Contact",
    entityId: contactId,
    metadata: { source },
    req,
  });
  return prisma.contact.findFirst({ where: { id: contactId, organizationId } });
}
