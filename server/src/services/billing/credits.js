import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { ForbiddenError } from "../../lib/errors.js";
import { monthStart, planFor } from "../plans/index.js";

/**
 * AI credits. One credit is one answer written with our AI key. The plan's
 * monthly credits go first, then the extra ones, which do not expire. A business
 * with its own key never uses any.
 */

async function usedThisMonth(db, organizationId) {
  const { _sum } = await db.creditEntry.aggregate({
    where: { organizationId, kind: "answer", createdAt: { gte: monthStart() } },
    _sum: { amount: true },
  });
  return Math.abs(_sum.amount ?? 0);
}

/** `left` is null when the plan has no limit. */
export async function getCredits(organizationId) {
  const [{ limits, billing }, used] = await Promise.all([
    planFor(organizationId),
    usedThisMonth(prisma, organizationId),
  ]);
  const monthly = limits.aiCredits;
  const extra = billing?.credits ?? 0;
  const left = monthly === null ? null : Math.max(0, monthly - used) + extra;
  return { monthly, used, extra, left, low: left !== null && left <= Math.max(20, Math.round(monthly * 0.1)) };
}

/** True when an answer on our key may be written. */
export async function hasCredits({ organizationId, config }) {
  if (!config.modelFixed) return true;
  const { left } = await getCredits(organizationId);
  return left === null || left > 0;
}

export async function assertCredits(args) {
  if (!(await hasCredits(args))) throw new ForbiddenError("Your AI credits are used up. Ask us for more.");
}

/** One lock per business, so two answers at once cannot both take the last credit. */
async function locked(organizationId, task) {
  await prisma.organizationBilling.upsert({ where: { organizationId }, create: { organizationId }, update: {} });
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "OrganizationBilling" WHERE "organizationId" = ${organizationId} FOR UPDATE`;
    const billing = await tx.organizationBilling.findUniqueOrThrow({ where: { organizationId } });
    return task(tx, billing);
  });
}

/** Take one credit for an answer. The same `key` is only charged once. */
export async function chargeAnswer({ organizationId, config, key = null }) {
  if (!config.modelFixed) return;
  const { limits } = await planFor(organizationId);
  try {
    await locked(organizationId, async (tx, billing) => {
      const beyond = limits.aiCredits !== null && (await usedThisMonth(tx, organizationId)) >= limits.aiCredits;
      const extra = beyond && billing.credits > 0 ? -1 : 0;
      await tx.creditEntry.create({ data: { organizationId, kind: "answer", amount: -1, extra, key } });
      if (extra) {
        await tx.organizationBilling.update({ where: { organizationId }, data: { credits: { decrement: 1 } } });
      }
    });
  } catch (error) {
    if (!key || !isUniqueConstraintError(error)) throw error;
  }
}

/** Add or take away extra credits. They never go below zero. */
export async function changeCredits({ organizationId, amount, kind, note = null, tx = null }) {
  const apply = async (db, billing) => {
    const extra = Math.max(-billing.credits, amount);
    await db.organizationBilling.update({ where: { organizationId }, data: { credits: { increment: extra } } });
    await db.creditEntry.create({ data: { organizationId, kind, amount: extra, extra, note } });
    return billing.credits + extra;
  };
  if (!tx) return locked(organizationId, apply);
  await tx.organizationBilling.upsert({ where: { organizationId }, create: { organizationId }, update: {} });
  await tx.$queryRaw`SELECT 1 FROM "OrganizationBilling" WHERE "organizationId" = ${organizationId} FOR UPDATE`;
  return apply(tx, await tx.organizationBilling.findUniqueOrThrow({ where: { organizationId } }));
}
