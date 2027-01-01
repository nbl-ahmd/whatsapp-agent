import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { QUEUE_TOPIC } from "../../lib/constants.js";
import { logger } from "../../lib/logger.js";
import { queue } from "../../lib/queue.js";
import { sendEmail } from "../email/index.js";
import { CONNECTION_METHOD } from "../settings/index.js";
import { resolveAccessTokenForAccount } from "./credentials.js";
import { unsubscribeApp } from "./meta-client.js";

/**
 * What happens to a connection after it was made: Meta or the owner ends it, Meta
 * restricts it, or its token runs out. Nobody is looking at the app when that
 * happens, so the owners and admins also get an email.
 */

const WARN_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;
const throughOurApp = (account) => account.connectionMethod === CONNECTION_METHOD.EMBEDDED_SIGNUP;

const LOST = {
  status: "DISCONNECTED",
  subject: "Your WhatsApp number was disconnected",
  text: "WhatsApp messages no longer reach us, and we cannot answer your customers. Connect the number again to go on.",
};
const BACK = { status: "CONNECTED", subject: null };
const RESTRICTED = {
  status: "FLAGGED",
  subject: "Meta restricted your WhatsApp account",
  text: "Some messages may not be sent. Open WhatsApp Manager to see why, and what Meta asks of you.",
};

/** What the news means for the numbers, or null when it changes nothing for them. */
function effectOf({ event, banState }, account) {
  // In a business's own Meta app these can be about some other partner it works with.
  const ours = throughOurApp(account);
  switch (event) {
    case "PARTNER_REMOVED":
    case "PARTNER_APP_UNINSTALLED":
    case "ACCOUNT_OFFBOARDED":
      return ours ? LOST : null;
    case "ACCOUNT_RECONNECTED":
      return ours ? BACK : null;
    case "ACCOUNT_DELETED":
      return LOST;
    case "DISABLED_UPDATE":
      if (banState === "REINSTATE") return BACK;
      return banState ? RESTRICTED : null;
    case "ACCOUNT_RESTRICTION":
    case "ACCOUNT_VIOLATION":
      return RESTRICTED;
    default:
      return null;
  }
}

export async function tellTeam({ organizationId, subject, text, key }) {
  const people = await prisma.user.findMany({
    where: { organizationId, isActive: true, role: { in: ["OWNER", "ADMIN"] } },
    select: { id: true, email: true },
  });
  const link = `${env.frontendUrl.split(",")[0].trim().replace(/\/$/, "")}/whatsapp/connection`;
  const results = await Promise.allSettled(
    people.map(({ id, email }) =>
      sendEmail({ to: email, subject, text: `${text}\n\n${link}`, idempotencyKey: `${key}:${id}` }),
    ),
  );
  for (const { reason } of results) {
    if (reason) logger.warn("Could not email about a WhatsApp connection", { organizationId, error: reason.message });
  }
}

/** Apply news that `authorizeAccountNews` already accepted for this account. */
export async function applyAccountChange({ account, change, eventId }) {
  const effect = effectOf(change, account);
  if (!effect) return false;
  const { organizationId } = account;

  // A number that was never activated stays pending when the account comes back.
  const { count } = await prisma.whatsAppPhoneNumber.updateMany({
    where: {
      organizationId,
      whatsappAccountId: account.id,
      providerMode: "meta",
      status: effect === BACK ? { in: ["DISCONNECTED", "FLAGGED"] } : { not: effect.status },
    },
    data: { status: effect.status },
  });
  await recordAudit({
    organizationId,
    actorType: "system",
    action: "whatsapp.account.changed",
    entityType: "WhatsAppAccount",
    entityId: account.id,
    metadata: { event: change.event, reason: change.reason, restrictions: change.restrictions, numbers: count },
  });
  if (count && effect.subject) await tellTeam({ organizationId, ...effect, key: `account:${eventId}` });
  return true;
}

/** Remind the team a week before the token from Meta's window runs out. */
export async function watchTokenExpiry({ id, organizationId, tokenExpiresAt }) {
  if (!tokenExpiresAt) return;
  await queue.enqueue(
    QUEUE_TOPIC.WHATSAPP_TOKEN_EXPIRY,
    { organizationId, accountId: id, expiresAt: tokenExpiresAt.toISOString() },
    {
      dedupeKey: `token-expiry:${id}:${tokenExpiresAt.getTime()}`,
      runAt: new Date(Math.max(Date.now(), tokenExpiresAt.getTime() - WARN_BEFORE_MS)),
    },
  );
}

export async function warnAboutToken({ organizationId, accountId, expiresAt }) {
  const account = await prisma.whatsAppAccount.findFirst({ where: { id: accountId, organizationId } });
  // Connected again since, or removed: this warning is about a token nobody uses.
  if (account?.tokenExpiresAt?.toISOString() !== expiresAt) return;
  await tellTeam({
    organizationId,
    subject: "Connect your WhatsApp number again this week",
    text: `Meta's permission for your number ends on ${expiresAt.slice(0, 10)}. Press "Connect with Meta" again before then, or messages stop.`,
    key: `token:${accountId}:${expiresAt}`,
  });
}

/** The last number of an account is going: ask Meta to stop sending its messages here. */
export async function stopDeliveries(account) {
  // In the business's own app, other tools of theirs may depend on the subscription.
  if (!throughOurApp(account) || !account.wabaId) return;
  const shared = await prisma.whatsAppAccount.count({
    where: { wabaId: account.wabaId, id: { not: account.id }, connectionMethod: CONNECTION_METHOD.EMBEDDED_SIGNUP },
  });
  if (shared) return;
  try {
    await unsubscribeApp(account.wabaId, { accessToken: await resolveAccessTokenForAccount(account) });
  } catch (error) {
    // The owner may already have removed us at Meta. Deliveries without a number are ignored anyway.
    logger.warn("Could not unsubscribe from a WhatsApp account", { error: error.message });
  }
}
