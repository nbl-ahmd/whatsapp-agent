import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { asEnum, asInt, asString } from "../../lib/validate.js";
import { listPlans, planFor, planName } from "../plans/index.js";
import { MAX_AMOUNT, METHODS, creditsFor, getPlatformSetting, recordPayment } from "./index.js";

/**
 * A business says "I have paid" and we check our bank before anything changes.
 * A request on its own gives nothing; approving one records a real payment.
 */

const MAX_WAITING = 5;

const OWN_FIELDS = {
  id: true, kind: true, plan: true, months: true, amount: true, currency: true, credits: true,
  method: true, reference: true, status: true, reason: true, createdAt: true,
};

/** What this business can pay for: plans with a price, and credits if it uses our AI. */
export async function getPayOptions(organizationId) {
  const [plans, own, platform, organization] = await Promise.all([
    listPlans(),
    planFor(organizationId),
    getPlatformSetting(),
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { accountType: true } }),
  ]);
  return {
    // The agreed price is for the plan they are on.
    plans: plans
      .map(({ name, price }) => ({ name, price: name === own.name ? own.price : price }))
      .filter(({ name, price }) => name !== "trial" && price > 0),
    // Without a monthly limit, extra credits would be paid for and never used.
    creditPrice: organization.accountType === "byok" || own.limits.aiCredits === null ? null : platform.creditPrice,
    currency: platform.currency,
  };
}

/** What waits, and what was refused in the last two weeks. */
export const listOwnRequests = (organizationId) =>
  prisma.paymentRequest.findMany({
    where: {
      organizationId,
      OR: [{ status: "pending" }, { status: "rejected", decidedAt: { gte: new Date(Date.now() - 14 * 86_400_000) } }],
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: OWN_FIELDS,
  });

/** The price is always worked out here; what the browser thinks it costs is not used. */
export async function createPaymentRequest({ organizationId, data, requestedBy }) {
  const kind = asEnum(data.kind, "kind", ["plan", "credits"], { required: true });
  const method = asEnum(data.method, "method", METHODS, { required: true });
  const reference = asString(data.reference, "reference", { max: 200 }) || null;
  if (!reference && method !== "cash") throw new ValidationError("Enter the payment reference, so we can find your payment");
  const requestId = asString(data.requestId, "requestId", { required: true, max: 80 });
  const options = await getPayOptions(organizationId);

  const values = { kind, method, reference, currency: options.currency };
  if (kind === "plan") {
    const plan = options.plans.find(({ name }) => name === data.plan);
    if (!plan) throw new ValidationError("Choose a plan");
    values.plan = plan.name;
    values.months = asInt(data.months, "months", { min: 1, max: 12, fallback: 1 });
    values.amount = plan.price * values.months;
    if (values.amount > MAX_AMOUNT) throw new ValidationError("That amount is too large");
  } else {
    if (!options.creditPrice) throw new ValidationError("Credits cannot be bought here yet. Contact us.");
    values.amount = asInt(data.amount, "amount", { min: 1, max: MAX_AMOUNT });
    if (values.amount === undefined) throw new ValidationError("Enter the amount you paid");
    values.creditPrice = options.creditPrice;
    values.credits = creditsFor(values.amount, options.creditPrice);
    if (!values.credits) throw new ValidationError("That amount is less than the price of one credit");
  }

  const seen = await prisma.paymentRequest.findUnique({ where: { requestId } });
  if (!seen && (await prisma.paymentRequest.count({ where: { organizationId, status: "pending" } })) >= MAX_WAITING) {
    throw new ConflictError("We are still checking your earlier payments. Please wait for those first.");
  }
  try {
    return { created: true, request: await prisma.paymentRequest.create({ data: { ...values, organizationId, requestId, requestedBy } }) };
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    // The button was pressed twice.
    const saved = await prisma.paymentRequest.findFirst({ where: { requestId, organizationId } });
    if (!saved || saved.amount !== values.amount || saved.kind !== kind) {
      throw new ConflictError("This was already sent with other details. Reload the page to see it.");
    }
    return { created: false, request: saved };
  }
}

/** Only one of cancel, approve and reject can win. */
async function decide(db, where, data) {
  const { count } = await db.paymentRequest.updateMany({ where: { ...where, status: "pending" }, data: { ...data, decidedAt: new Date() } });
  if (count) return;
  if (await db.paymentRequest.count({ where })) throw new ConflictError("This was already decided. Reload the page.");
  throw new NotFoundError("Payment not found");
}

export const cancelPaymentRequest = ({ organizationId, id }) =>
  decide(prisma, { id, organizationId }, { status: "cancelled" });

export const countWaiting = (where = {}) => prisma.paymentRequest.count({ where: { ...where, status: "pending" } });

/** For us: what waits, and what was decided lately. Marks a reference that was seen before. */
export async function listPaymentRequests() {
  const include = {
    organization: { select: { name: true, plan: true, accountType: true, billing: { select: { paidUntil: true } } } },
  };
  const [waiting, decided] = await Promise.all([
    prisma.paymentRequest.findMany({ where: { status: "pending" }, orderBy: { createdAt: "asc" }, take: 200, include }),
    prisma.paymentRequest.findMany({
      where: { status: { in: ["approved", "rejected"] } },
      orderBy: { decidedAt: "desc" },
      take: 30,
      include,
    }),
  ]);
  const repeated = waiting.length
    ? await prisma.$queryRaw`
        WITH waiting AS (
          SELECT "id", regexp_replace(upper("reference"), '[^A-Z0-9]', '', 'g') AS ref
          FROM "PaymentRequest" WHERE "status" = 'pending' AND "reference" IS NOT NULL
        )
        SELECT w."id" FROM waiting w
        WHERE w.ref <> '' AND (
          EXISTS (SELECT 1 FROM "Payment" p WHERE p."voidedAt" IS NULL AND regexp_replace(upper(p."reference"), '[^A-Z0-9]', '', 'g') = w.ref)
          OR EXISTS (SELECT 1 FROM waiting o WHERE o."id" <> w."id" AND o.ref = w.ref)
        )`
    : [];
  const again = new Set(repeated.map(({ id }) => id));
  const shape = ({ organization, requestId: _requestId, ...request }) => ({
    ...request,
    client: organization.name,
    clientPlan: planName(organization.plan),
    ownKey: organization.accountType === "byok",
    paidUntil: organization.billing?.paidUntil ?? null,
    seenBefore: again.has(request.id),
  });
  return { waiting: waiting.map(shape), decided: decided.map(shape) };
}

/** The money is there. `data` holds what really arrived, which may differ from what they said. */
export async function approvePaymentRequest({ id, data, decidedBy }) {
  return prisma.$transaction(async (tx) => {
    await decide(tx, { id }, { status: "approved", decidedBy });
    const request = await tx.paymentRequest.findUniqueOrThrow({ where: { id } });
    const payment = await recordPayment({
      organizationId: request.organizationId,
      recordedBy: decidedBy,
      currency: request.currency,
      // Credits cost what they did when the client paid.
      creditPrice: request.creditPrice,
      tx,
      data: {
        kind: request.kind,
        plan: data.plan ?? request.plan,
        amount: data.amount ?? request.amount,
        credits: data.credits,
        paidUntil: data.paidUntil,
        currentPaidUntil: data.currentPaidUntil,
        method: request.method,
        reference: request.reference,
        paidAt: request.createdAt.toISOString(),
        requestId: `request:${id}`,
      },
    });
    await tx.paymentRequest.update({ where: { id }, data: { paymentId: payment.id } });
    return payment;
  });
}

export async function rejectPaymentRequest({ id, data, decidedBy }) {
  const reason = asString(data.reason, "reason", { required: true, max: 300 });
  await decide(prisma, { id }, { status: "rejected", reason, decidedBy });
  return prisma.paymentRequest.findUniqueOrThrow({ where: { id } });
}
