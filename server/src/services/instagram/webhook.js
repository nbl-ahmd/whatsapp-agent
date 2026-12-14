import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { logger } from "../../lib/logger.js";
import { verifySignature } from "../webhooks/verify.js";

/**
 * Instagram events are verified and stored; acting on them comes next.
 */

/**
 * Meta's docs do not say which app secret signs Instagram deliveries, so either
 * of this app's two is accepted, and the log shows which one it was.
 */
export function verifyInstagramSignature(rawBody, header) {
  if (verifySignature(rawBody, header, env.instagram.appSecret)) return "instagram";
  if (verifySignature(rawBody, header, env.instagram.altSecret)) return "meta";
  if (verifySignature(rawBody, header, env.meta.appSecret)) return "meta";
  logger.warn("Instagram signature did not match", {
    instagramSecretSet: Boolean(env.instagram.appSecret),
    metaSecretSet: Boolean(env.instagram.altSecret || env.meta.appSecret),
  });
  return null;
}

export async function storeInstagramEvent({ rawBody, payload, signedWith }) {
  const ids = (payload?.entry ?? []).map((entry) => String(entry.id));
  const account = await prisma.instagramAccount.findFirst({
    where: { igUserId: { in: ids }, status: "connected" },
  });
  // Nothing is kept for accounts no organization has connected.
  if (!account) {
    logger.warn("Instagram event for an unknown account", { ids, signedWith });
    return;
  }

  logger.info("Instagram event received", { signedWith });
  try {
    await prisma.webhookEvent.create({
      data: {
        source: "instagram",
        externalEventId: createHash("sha256").update(rawBody).digest("hex"),
        organizationId: account.organizationId,
        payload,
        status: "ignored",
      },
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }
}
