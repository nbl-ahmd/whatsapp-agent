import { randomUUID, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { QUEUE_TOPIC } from "../../lib/constants.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto.js";
import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { queue } from "../../lib/queue.js";
import { keyedHash } from "../../lib/tokens.js";
import * as instagram from "./api.js";

const STATE_TTL_MS = 10 * 60_000;
const REFRESH_BEFORE_MS = 7 * 24 * 60 * 60_000;

/** Never return the token, not even encrypted. */
const PUBLIC_FIELDS = {
  id: true,
  username: true,
  status: true,
  tokenExpiresAt: true,
  createdAt: true,
};

export const isConfigured = () => Boolean(env.instagram.appId && env.instagram.appSecret);

export const redirectUri = () =>
  `${env.frontendUrl.split(",")[0].trim().replace(/\/$/, "")}/instagram/callback`;

// A separate prefix keeps this from ever being accepted as a session token.
const signState = (body) => keyedHash(`instagram-oauth:${body}`);

function createState({ organizationId, userId }) {
  const body = Buffer.from(
    JSON.stringify({ organizationId, userId, exp: Date.now() + STATE_TTL_MS, nonce: randomUUID() }),
  ).toString("base64url");
  return `${body}.${signState(body)}`;
}

/** The state must be ours, unexpired, and started by the person finishing it. */
function checkState(state, { organizationId, userId }) {
  const [body = "", signature = ""] = String(state).split(".");
  const given = Buffer.from(signature);
  const wanted = Buffer.from(signState(body));
  const signed = given.length === wanted.length && timingSafeEqual(given, wanted);
  const claims = signed ? JSON.parse(Buffer.from(body, "base64url").toString("utf8")) : null;

  if (
    !claims ||
    claims.exp < Date.now() ||
    claims.organizationId !== organizationId ||
    claims.userId !== userId
  ) {
    throw new ValidationError("This Instagram connection link has expired. Start again.");
  }
}

export function startConnection({ organizationId, userId }) {
  if (!isConfigured()) throw new ValidationError("Instagram is not set up on this server yet");
  return instagram.authorizeUrl({
    redirectUri: redirectUri(),
    state: createState({ organizationId, userId }),
  });
}

export async function completeConnection({ organizationId, userId, code, state, req = null }) {
  checkState(state, { organizationId, userId });
  const token = await instagram.exchangeCode({
    // Instagram appends "#_" to the redirect; it is not part of the code.
    code: String(code ?? "").replace(/#_$/, ""),
    redirectUri: redirectUri(),
  });
  const profile = await instagram.getProfile(token.access_token);
  const igUserId = String(profile.user_id);

  const existing = await prisma.instagramAccount.findUnique({ where: { igUserId } });
  if (existing && existing.organizationId !== organizationId) {
    throw new ConflictError("This Instagram account is connected to another organization");
  }

  const data = {
    username: profile.username,
    accessToken: encryptSecret(token.access_token),
    tokenExpiresAt: new Date(Date.now() + token.expires_in * 1000),
    status: "connected",
  };
  const account = await prisma.instagramAccount.upsert({
    where: { igUserId },
    update: data,
    create: { ...data, organizationId, igUserId },
  });

  await enqueueRefresh(account);
  await recordAudit({
    organizationId,
    userId,
    action: "instagram.connected",
    entityType: "InstagramAccount",
    entityId: account.id,
    req,
  });

  // The account stays connected if these fail; reconnecting retries them.
  // Asked separately because comments need a higher access level than messages.
  const subscribe = (fields) =>
    instagram
      .subscribeWebhooks({ igUserId, accessToken: token.access_token, fields })
      .then(() => true)
      .catch((error) => {
        logger.warn("Instagram webhook subscription failed", { fields, error: error.message });
        return false;
      });
  const subscribed = await subscribe("messages,messaging_postbacks");
  const comments = await subscribe("comments");

  return { username: account.username, subscribed, comments };
}

export async function listAccounts({ organizationId }) {
  const accounts = await prisma.instagramAccount.findMany({
    where: { organizationId },
    select: { ...PUBLIC_FIELDS, igUserId: true },
    orderBy: { createdAt: "asc" },
  });
  // The last delivery shows the owner that the webhook really is working.
  return Promise.all(
    accounts.map(async ({ igUserId, ...account }) => {
      const last = await prisma.webhookEvent.findFirst({
        where: {
          organizationId,
          source: "instagram",
          payload: { path: ["entry", "0", "id"], equals: igUserId },
        },
        orderBy: { receivedAt: "desc" },
        select: { receivedAt: true },
      });
      return { ...account, lastEventAt: last?.receivedAt ?? null };
    }),
  );
}

export async function disconnectAccount({ organizationId, accountId, userId = null, req = null }) {
  // Deleting would take the conversation history with it, so drop only access.
  const { count } = await prisma.instagramAccount.updateMany({
    where: { id: accountId, organizationId },
    data: { status: "disconnected", accessToken: encryptSecret("revoked") },
  });
  if (!count) throw new NotFoundError("Instagram account not found");
  await recordAudit({
    organizationId,
    userId,
    action: "instagram.disconnected",
    entityType: "InstagramAccount",
    entityId: accountId,
    req,
  });
}

function enqueueRefresh(account) {
  return queue.enqueue(
    QUEUE_TOPIC.INSTAGRAM_REFRESH,
    { organizationId: account.organizationId, accountId: account.id },
    {
      dedupeKey: `instagram-refresh:${account.id}:${account.tokenExpiresAt.getTime()}`,
      runAt: new Date(account.tokenExpiresAt.getTime() - REFRESH_BEFORE_MS),
    },
  );
}

/** Queue handler: renew a token a week before it lapses. */
export async function refreshAccountToken({ organizationId, accountId }) {
  const account = await prisma.instagramAccount.findFirst({
    where: { id: accountId, organizationId, status: "connected" },
  });
  if (!account) return;

  try {
    const token = await instagram.refreshToken(decryptSecret(account.accessToken));
    const updated = await prisma.instagramAccount.update({
      where: { id: account.id },
      data: {
        accessToken: encryptSecret(token.access_token),
        tokenExpiresAt: new Date(Date.now() + token.expires_in * 1000),
      },
    });
    await enqueueRefresh(updated);
  } catch (error) {
    // A lapsed token cannot be refreshed; ask the owner to connect again.
    if (account.tokenExpiresAt < new Date()) {
      await prisma.instagramAccount.update({
        where: { id: account.id },
        data: { status: "reconnect_required" },
      });
      return;
    }
    throw error;
  }
}

/** Re-queue anything a restart left unqueued; the job key prevents duplicates. */
export async function resumeInstagramRefreshes() {
  const accounts = await prisma.instagramAccount.findMany({ where: { status: "connected" } });
  for (const account of accounts) await enqueueRefresh(account);
}
