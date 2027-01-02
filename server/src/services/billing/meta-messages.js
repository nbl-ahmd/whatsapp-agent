import { prisma } from "../../db/prisma.js";
import { monthStart } from "../plans/index.js";

/** Replies Meta includes per number each month, since 1 October 2026. */
export const REPLIES_INCLUDED = 1000;

/** This month's messages as Meta's delivery reports count them. */
export async function getMetaMessages({ organizationId }) {
  const where = { organizationId, pricingCategory: { not: null }, createdAt: { gte: monthStart() } };
  const [rows, numbers] = await Promise.all([
    prisma.message.groupBy({ by: ["phoneNumberId", "pricingCategory", "pricingType"], where, _count: true }),
    prisma.whatsAppPhoneNumber.findMany({ where: { organizationId }, select: { id: true, displayPhoneNumber: true } }),
  ]);

  const categories = new Map();
  const replies = new Map();
  for (const { phoneNumberId, pricingCategory, pricingType, _count } of rows) {
    const row = categories.get(pricingCategory) ?? { category: pricingCategory, charged: 0, free: 0 };
    row[String(pricingType).startsWith("free") ? "free" : "charged"] += _count;
    categories.set(pricingCategory, row);
    // Replies after an ad are free on their own and do not use up the included ones.
    if (pricingCategory === "service" && pricingType !== "free_entry_point") {
      replies.set(phoneNumberId, (replies.get(phoneNumberId) ?? 0) + _count);
    }
  }
  return {
    categories: [...categories.values()].sort((a, b) => b.charged + b.free - (a.charged + a.free)),
    replies: numbers
      .filter(({ id }) => replies.has(id))
      .map(({ id, displayPhoneNumber }) => ({ number: displayPhoneNumber, sent: replies.get(id) })),
    repliesIncluded: REPLIES_INCLUDED,
  };
}
