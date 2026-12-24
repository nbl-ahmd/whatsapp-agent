import { assertWithinPlan } from "../plans/index.js";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { encryptSecret } from "../../lib/crypto.js";
import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { keyedHash } from "../../lib/tokens.js";
import { getInstagramConfig } from "../settings/index.js";
import * as instagram from "./api.js";

const STATE_TTL_MS = 10 * 60_000;

/** Never return the token, not even encrypted. */
const PUBLIC_FIELDS = {
  id: true,
  username: true,
  status: true,
  tokenExpiresAt: true,
  createdAt: true,
};

/** Whether this organization has a Meta app to connect Instagram through. */
export const isConfigured = async ({ organizationId }) =>
  (await getInstagramConfig({ organizationId })).configured;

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

async function requireApp(organizationId) {
  const app = await getInstagramConfig({ organizationId });
  if (!app.configured) {
    throw new ValidationError("Add your Meta app's details on the Instagram page, under Connection, first");
  }
  return app;
}

export async function startConnection({ organizationId, userId }) {
  return instagram.authorizeUrl({
    app: await requireApp(organizationId),
    redirectUri: redirectUri(),
    state: createState({ organizationId, userId }),
  });
}

export async function completeConnection({ organizationId, userId, code, state, req = null }) {
  checkState(state, { organizationId, userId });
  const token = await instagram.exchangeCode({
    app: await requireApp(organizationId),
    // A "#_" can be appended to the redirect; it is not part of the code.
    code: String(code ?? "").replace(/#_$/, ""),
    redirectUri: redirectUri(),
  });
  const shared = await instagram.listAssignedAccounts(token.access_token);
  if (!shared.length) {
    throw new ValidationError("No Instagram account was shared. Connect again and select one.");
  }

  // Check them all before writing any, so a refusal leaves nothing behind.
  const taken = await prisma.instagramAccount.findFirst({
    where: {
      igUserId: { in: shared.map((account) => String(account.id)) },
      organizationId: { not: organizationId },
    },
  });
  if (taken) {
    throw new ConflictError("One of these Instagram accounts is connected to another organization");
  }

  // Reconnecting an account already in use is always allowed.
  const ids = shared.map((account) => String(account.id));
  const known = await prisma.instagramAccount.count({
    where: { organizationId, igUserId: { in: ids }, status: { not: "disconnected" } },
  });
  if (ids.length > known) {
    await assertWithinPlan(organizationId, "instagramAccounts", ids.length - known);
  }

  const connected = [];
  for (const shownAccount of shared) {
    connected.push(await connectAccount({ organizationId, userId, token, shownAccount, req }));
  }
  return { accounts: connected };
}

async function connectAccount({ organizationId, userId, token, shownAccount, req }) {
  const igUserId = String(shownAccount.id);
  const data = {
    username: shownAccount.username,
    accessToken: encryptSecret(token.access_token),
    // System-user tokens do not expire unless the configuration says so.
    tokenExpiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null,
    status: "connected",
  };
  const account = await prisma.instagramAccount.upsert({
    where: { igUserId },
    update: data,
    create: { ...data, organizationId, igUserId },
  });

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
