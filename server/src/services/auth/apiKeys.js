import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { NotFoundError } from "../../lib/errors.js";
import { asString } from "../../lib/validate.js";

/**
 * Per-organization keys for server-to-server sends. The key is shown once; only
 * its hash is stored, and the tenant always comes from the matching row.
 */

const hash = (key) => createHash("sha256").update(key).digest("hex");
const PUBLIC_FIELDS = { id: true, name: true, prefix: true, lastUsedAt: true, createdAt: true };

export function listApiKeys({ organizationId }) {
  return prisma.apiKey.findMany({
    where: { organizationId, revokedAt: null },
    select: PUBLIC_FIELDS,
    orderBy: { createdAt: "desc" },
  });
}

export async function createApiKey({ organizationId, name, userId = null, req = null }) {
  const key = `wak_${randomBytes(32).toString("base64url")}`;
  const record = await prisma.apiKey.create({
    data: {
      organizationId,
      name: asString(name, "name", { required: true, max: 80 }),
      prefix: key.slice(0, 10),
      keyHash: hash(key),
    },
    select: PUBLIC_FIELDS,
  });
  await recordAudit({
    organizationId,
    userId,
    action: "api_key.created",
    entityType: "ApiKey",
    entityId: record.id,
    req,
  });
  return { ...record, key };
}

export async function revokeApiKey({ organizationId, id, userId = null, req = null }) {
  const { count } = await prisma.apiKey.updateMany({
    where: { id, organizationId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (!count) throw new NotFoundError("API key not found");
  await recordAudit({
    organizationId,
    userId,
    action: "api_key.revoked",
    entityType: "ApiKey",
    entityId: id,
    req,
  });
}

/** The owning organization's id, or null when the key is unknown or revoked. */
export async function organizationForApiKey(key) {
  if (!key) return null;
  const record = await prisma.apiKey.findUnique({ where: { keyHash: hash(key) } });
  if (!record || record.revokedAt) return null;
  await prisma.apiKey.update({ where: { id: record.id }, data: { lastUsedAt: new Date() } });
  return record.organizationId;
}
