import { getMetaMessages } from "./meta-messages.js";
import { randomUUID } from "node:crypto";
import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { asEnum, asInt, asString } from "../../lib/validate.js";
import { PLANS, getPlanUsage, planFor, planName } from "../plans/index.js";
import { changeCredits, getCredits } from "./credits.js";
import { getPayOptions, listOwnRequests } from "./requests.js";

/** Plans, payments and what a business is told about both. Money is never moved here, only written down. */

export const METHODS = ["upi", "bank", "card", "cash", "other"];
export const MAX_AMOUNT = 1_000_000_000;

export async function getPlatformSetting() {
  const saved = await prisma.platformSetting.findUnique({ where: { id: 1 } });
  return { currency: saved?.currency ?? "INR", howToPay: saved?.howToPay ?? "", creditPrice: saved?.creditPrice ?? null };
}

/** Whole credits that an amount buys. */
export const creditsFor = (amount, creditPrice) => (creditPrice ? Math.floor(amount / creditPrice) : 0);

/** A date from a form. Date-only values last until the end of that day. */
export function asDay(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const text = asString(value, field, { max: 40 });
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T23:59:59.000Z` : text);
  if (Number.isNaN(date.getTime())) throw new ValidationError(`${field} must be a date`);
  return date;
}

const isBilled = (billing, price) => Boolean(billing?.paidUntil || price);

export function paymentState({ billing, price, now = Date.now() }) {
  if (!isBilled(billing, price)) return "none";
  if (!billing?.paidUntil) return "unpaid";
  const days = (billing.paidUntil.getTime() - now) / 86_400_000;
  return days < 0 ? "overdue" : days <= 7 ? "due_soon" : "paid";
}

/** For the business itself: no notes, no costs. */
export async function getOwnBilling({ organizationId }) {
  const [plan, usage, credits, platform, organization, payments, pay, requests, metaMessages] = await Promise.all([
    planFor(organizationId),
    getPlanUsage(organizationId),
    getCredits(organizationId),
    getPlatformSetting(),
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { accountType: true } }),
    prisma.payment.findMany({
      where: { organizationId, voidedAt: null },
      orderBy: { paidAt: "desc" },
      take: 50,
      select: { id: true, kind: true, amount: true, currency: true, method: true, reference: true, plan: true, paidUntil: true, credits: true, paidAt: true },
    }),
    getPayOptions(organizationId),
    listOwnRequests(organizationId),
    getMetaMessages({ organizationId }),
  ]);
  return {
    metaMessages,
    plan: plan.name,
    price: plan.price,
    currency: platform.currency,
    howToPay: platform.howToPay,
    paidUntil: plan.billing?.paidUntil ?? null,
    payment: paymentState({ billing: plan.billing, price: plan.price }),
    paused: Boolean(plan.billing?.pausedAt),
    // A business on its own AI key does not use credits.
    credits: organization.accountType === "byok" ? null : credits,
    usage,
    payments,
    pay: { plans: pay.plans, creditPrice: pay.creditPrice },
    requests,
  };
}

/**
 * Write down money that has arrived, and give what it paid for. Credits are worked
 * out from the amount unless a number is given.
 */
export async function recordPayment({ organizationId, data, recordedBy, tx = null, ...agreed }) {
  const kind = asEnum(data.kind, "kind", ["plan", "credits"], { required: true });
  const amount = asInt(data.amount, "amount", { min: 0, max: MAX_AMOUNT });
  if (amount === undefined) throw new ValidationError("Enter the amount");
  const method = asEnum(data.method, "method", METHODS, { required: true });
  const reference = asString(data.reference, "reference", { max: 200 }) || null;
  const requestId = asString(data.requestId, "requestId", { max: 80 }) || randomUUID();
  const paidAt = asDay(data.paidAt, "paidAt") ?? new Date();
  if (paidAt.getTime() > Date.now() + 86_400_000) throw new ValidationError("The payment date is in the future");
  const plan = kind === "plan" ? asEnum(data.plan, "plan", Object.keys(PLANS), { required: true }) : null;
  const paidUntil = kind === "plan" ? asDay(data.paidUntil, "paidUntil") : null;
  if (kind === "plan" && !paidUntil) throw new ValidationError("Choose until when this pays for");
  const platform = await getPlatformSetting();
  const currency = agreed.currency ?? platform.currency;
  const creditPrice = agreed.creditPrice ?? platform.creditPrice;
  const computed = creditsFor(amount, creditPrice) || undefined;
  const credits = kind === "credits" ? asInt(data.credits, "credits", { min: 1, max: 10_000_000, fallback: computed }) : null;
  if (credits === undefined) {
    throw new ValidationError(creditPrice ? "That amount is less than the price of one credit" : "Enter how many credits");
  }

  const apply = async (tx) => {
      // One plan payment at a time, so the second sees the date the first one set.
      await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE`;
      const organization = await tx.organization.findUnique({ where: { id: organizationId }, include: { billing: true } });
      if (!organization) throw new NotFoundError("Business not found");
      const current = { plan: planName(organization.plan), paidUntil: organization.billing?.paidUntil ?? null, price: organization.billing?.price ?? null };
      if (plan && data.currentPaidUntil !== undefined && (current.paidUntil?.toISOString() ?? null) !== data.currentPaidUntil) {
        throw new ConflictError("This client's paid date has changed. Reload the page and check the new date.");
      }
      // An agreed price belongs to the plan it was agreed for.
      const endsPrice = Boolean(plan) && current.price !== null && current.plan !== "trial" && current.plan !== plan;
      const payment = await tx.payment.create({
        data: {
          organizationId, kind, amount, currency, method, reference, plan, paidUntil, credits, requestId, recordedBy, paidAt,
          before: plan ? { plan: organization.plan, paidUntil: current.paidUntil, ...(endsPrice ? { price: current.price } : {}) } : undefined,
        },
      });
      if (plan) {
        await tx.organization.update({ where: { id: organizationId }, data: { plan } });
        await tx.organizationBilling.upsert({
          where: { organizationId },
          create: { organizationId, paidUntil },
          update: { paidUntil, ...(endsPrice ? { price: null } : {}) },
        });
      } else {
        await changeCredits({ organizationId, amount: credits, kind: "topup", note: reference, tx });
      }
      return payment;
  };
  if (tx) return apply(tx);
  try {
    return await prisma.$transaction(apply);
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    // The button was pressed twice: the first press did the work.
    const saved = await prisma.payment.findUniqueOrThrow({ where: { requestId } });
    if (saved.organizationId !== organizationId || saved.amount !== amount || saved.kind !== kind) {
      throw new ConflictError("This payment was already recorded with other details. Reload the page to see it.");
    }
    return saved;
  }
}

/** Undo a payment written down by mistake. */
export async function voidPayment({ organizationId, paymentId }) {
  await prisma.$transaction(async (tx) => {
    const payment = await tx.payment.findFirst({ where: { id: paymentId, organizationId } });
    if (!payment) throw new NotFoundError("Payment not found");
    const { count } = await tx.payment.updateMany({ where: { id: payment.id, voidedAt: null }, data: { voidedAt: new Date() } });
    if (!count) throw new ConflictError("This payment was already removed");
    if (payment.kind === "credits") {
      await changeCredits({ organizationId, amount: -payment.credits, kind: "correction", note: "Payment removed", tx });
      return;
    }
    // Only put back what this payment set; a later change is kept.
    const current = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, include: { billing: true } });
    if (current.billing?.paidUntil?.getTime() === payment.paidUntil?.getTime()) {
      const { paidUntil } = payment.before ?? {};
      await tx.organizationBilling.update({ where: { organizationId }, data: { paidUntil: paidUntil ? new Date(paidUntil) : null } });
      if (current.plan === payment.plan) {
        await tx.organization.update({ where: { id: organizationId }, data: { plan: planName(payment.before?.plan) } });
        if (payment.before?.price !== undefined && current.billing.price === null) {
          await tx.organizationBilling.update({ where: { organizationId }, data: { price: payment.before.price } });
        }
      }
    }
  });
}
