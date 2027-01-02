import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { NotFoundError, ValidationError } from "../../lib/errors.js";
import { asBoolean, asEnum, asString } from "../../lib/validate.js";
import { chatCompletion } from "../ai/provider.js";
import { MAX_AMOUNT, asDay, getPlatformSetting, paymentState, recordPayment, voidPayment } from "../billing/index.js";
import { changeCredits, getCredits } from "../billing/credits.js";
import { approvePaymentRequest, countWaiting, listPaymentRequests, rejectPaymentRequest } from "../billing/requests.js";
import { getOnboarding } from "../onboarding/index.js";
import { LIMIT_KEYS, PLANS, getPlanUsage, listPlans, monthStart, planFor, planName } from "../plans/index.js";
import { ACCOUNT_TYPE, CONNECTION_METHOD, getCredentialSettings } from "../settings/index.js";

/**
 * The people who run the service look after every business from here. This is the
 * only code that reads across tenants; its routes all need `requireOperator`. It
 * never returns keys, contacts or what customers wrote.
 */

const FEATURES = ["ai", "voice", "campaigns"];

/** What was done, kept out of the business's own log. */
const audit = (req, action, organizationId, metadata) =>
  recordAudit({
    userId: req?.auth?.userId ?? null,
    action: `operator.${action}`,
    entityType: "Organization",
    entityId: organizationId,
    metadata,
    req,
  });

async function findOrganization(organizationId) {
  const organization = await prisma.organization.findUnique({ where: { id: organizationId }, include: { billing: true } });
  if (!organization) throw new NotFoundError("Business not found");
  return organization;
}

const requestOf = ({ accountType, settings, managedRequestedAt }) => {
  if (accountType === ACCOUNT_TYPE.BYOK && settings?.aiRequestedAt) return "ai_included";
  if (accountType !== ACCOUNT_TYPE.MANAGED && managedRequestedAt) return "managed";
  return null;
};

export async function listClients() {
  const since = monthStart();
  const [organizations, plans, platform, sent, costs, unpriced, answers, last, numbers, received, claims] = await Promise.all([
    prisma.organization.findMany({
      include: {
        billing: true,
        users: { select: { email: true, name: true, role: true }, orderBy: { createdAt: "asc" } },
      },
      orderBy: { createdAt: "desc" },
    }),
    listPlans(),
    getPlatformSetting(),
    prisma.message.groupBy({
      by: ["organizationId"],
      where: { direction: "outbound", origin: null, status: { not: "failed" }, createdAt: { gte: since } },
      _count: { _all: true },
    }),
    prisma.aiUsage.groupBy({ by: ["organizationId"], where: { createdAt: { gte: since } }, _sum: { cost: true } }),
    prisma.aiUsage.count({ where: { createdAt: { gte: since }, cost: null } }),
    prisma.creditEntry.groupBy({
      by: ["organizationId"],
      where: { kind: "answer", createdAt: { gte: since } },
      _sum: { amount: true },
    }),
    prisma.message.groupBy({ by: ["organizationId"], where: { direction: "inbound" }, _max: { createdAt: true } }),
    prisma.whatsAppPhoneNumber.groupBy({
      by: ["organizationId"],
      where: { providerMode: { not: "simulator" }, status: "CONNECTED" },
      _count: { _all: true },
    }),
    prisma.payment.groupBy({
      by: ["currency"],
      where: { voidedAt: null, paidAt: { gte: since } },
      _sum: { amount: true },
    }),
    prisma.paymentRequest.groupBy({ by: ["organizationId"], where: { status: "pending" }, _count: { _all: true } }),
  ]);
  const by = (rows, pick) => new Map(rows.map((row) => [row.organizationId, pick(row)]));
  const sentBy = by(sent, (row) => row._count._all);
  const costBy = by(costs, (row) => row._sum.cost ?? 0);
  const usedBy = by(answers, (row) => Math.abs(row._sum.amount ?? 0));
  const lastBy = by(last, (row) => row._max.createdAt);
  const numbersBy = by(numbers, (row) => row._count._all);
  const claimsBy = by(claims, (row) => row._count._all);

  const clients = organizations.map((organization) => {
    const { id, name, slug, accountType, billing, users, createdAt } = organization;
    const plan = plans.find((entry) => entry.name === planName(organization.plan));
    const limits = { ...plan.limits, ...(billing?.limits ?? {}) };
    const price = billing?.price ?? plan.price;
    const extra = billing?.credits ?? 0;
    const used = usedBy.get(id) ?? 0;
    const owner = users.find((user) => user.role === "OWNER") ?? users[0];
    return {
      id, name, slug, accountType, createdAt,
      plan: plan.name,
      price,
      owner: owner ? { name: owner.name, email: owner.email } : null,
      request: requestOf(organization),
      payment: paymentState({ billing, price }),
      paidUntil: billing?.paidUntil ?? null,
      toCheck: claimsBy.get(id) ?? 0,
      paused: Boolean(billing?.pausedAt),
      aiOff: Boolean(billing?.disabled.includes("ai")),
      messages: sentBy.get(id) ?? 0,
      creditsLeft:
        accountType === ACCOUNT_TYPE.BYOK || limits.aiCredits === null ? null : Math.max(0, limits.aiCredits - used) + extra,
      cost: costBy.get(id) ?? 0,
      connected: (numbersBy.get(id) ?? 0) > 0,
      lastMessageAt: lastBy.get(id) ?? null,
    };
  });

  return {
    clients,
    totals: {
      received: received.map((row) => ({ currency: row.currency, amount: row._sum.amount ?? 0 })),
      cost: clients.reduce((sum, client) => sum + client.cost, 0),
      unpriced,
    },
    currency: platform.currency,
  };
}

export async function getClient({ organizationId }) {
  const organization = await findOrganization(organizationId);
  const since = monthStart();
  const [plan, usage, credits, onboarding, keys, users, payments, changes, costs, numbers, instagram, lastLive, platform, toCheck] =
    await Promise.all([
      planFor(organizationId),
      getPlanUsage(organizationId),
      getCredits(organizationId),
      getOnboarding({ organizationId }),
      getCredentialSettings({ organizationId }),
      prisma.user.findMany({
        where: { organizationId },
        select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true, isOperator: true },
        orderBy: { createdAt: "asc" },
      }),
      prisma.payment.findMany({ where: { organizationId }, orderBy: { paidAt: "desc" }, take: 100 }),
      prisma.creditEntry.findMany({
        where: { organizationId, kind: { not: "answer" } },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
      prisma.aiUsage.groupBy({
        by: ["kind", "model"],
        where: { organizationId, createdAt: { gte: since } },
        _sum: { cost: true, inputTokens: true, outputTokens: true },
        _count: { _all: true, cost: true },
      }),
      prisma.whatsAppPhoneNumber.findMany({
        where: { organizationId, providerMode: { not: "simulator" }, status: { not: "DISCONNECTED" } },
        select: { displayPhoneNumber: true, status: true },
      }),
      prisma.instagramAccount.findMany({ where: { organizationId }, select: { username: true, status: true } }),
      prisma.message.findFirst({
        where: { organizationId, direction: "inbound", phoneNumber: { providerMode: { not: "simulator" } } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      getPlatformSetting(),
      countWaiting({ organizationId }),
    ]);

  // Connected through our app: there are no keys for them to save.
  const throughOurApp = await prisma.whatsAppAccount.count({
    where: { organizationId, connectionMethod: CONNECTION_METHOD.EMBEDDED_SIGNUP },
  });

  const done = Object.fromEntries(onboarding.steps.map((step) => [step.id, step.done]));
  const { billing } = organization;
  return {
    id: organization.id,
    name: organization.name,
    slug: organization.slug,
    createdAt: organization.createdAt,
    accountType: organization.accountType,
    request: requestOf(organization),
    plan: plan.name,
    planPrice: plan.price,
    price: billing?.price ?? null,
    currency: platform.currency,
    creditPrice: platform.creditPrice,
    toCheck,
    paidUntil: billing?.paidUntil ?? null,
    payment: paymentState({ billing, price: plan.price }),
    limits: billing?.limits ?? {},
    paused: Boolean(billing?.pausedAt),
    disabled: billing?.disabled ?? [],
    callsAllowed: organization.settings?.callsAllowed === true,
    callsStrict: organization.settings?.callsStrict === true,
    note: billing?.note ?? "",
    usage,
    credits,
    users,
    payments: payments.map(({ before: _before, requestId: _requestId, ...payment }) => payment),
    creditChanges: changes,
    costs: costs.map((row) => ({
      kind: row.kind,
      model: row.model,
      requests: row._count._all,
      inputTokens: row._sum.inputTokens ?? 0,
      outputTokens: row._sum.outputTokens ?? 0,
      cost: row._count.cost ? row._sum.cost : null,
    })),
    numbers,
    instagram,
    // Everything that must be true before real customers write.
    ready: [
      { label: "Plan and AI approved", done: onboarding.steps.some((step) => step.id === "ai") && keys.ai.ready },
      { label: "Meta keys saved", done: throughOurApp > 0 || (keys.meta.accessTokenConfigured && keys.meta.appSecretConfigured) },
      { label: "WhatsApp number connected", done: numbers.some((number) => number.status === "CONNECTED") },
      { label: "A real message has arrived", done: Boolean(lastLive) },
      { label: "Business facts added", done: done.knowledge },
      { label: "Automatic replies on", done: done.replies },
      { label: "Payment recorded", done: ["paid", "due_soon"].includes(paymentState({ billing, price: plan.price })) },
    ],
  };
}

const asLimit = (value, field) => {
  if (value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 100_000_000) throw new ValidationError(`${field} must be a whole number`);
  return number;
};

function asLimits(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ValidationError("limits must be an object");
  return Object.fromEntries(
    Object.entries(value).map(([key, limit]) => {
      if (!LIMIT_KEYS.includes(key)) throw new ValidationError(`Unknown limit "${key}"`);
      return [key, asLimit(limit, key)];
    }),
  );
}

const asPrice = (value) => {
  if (value === null || value === "") return null;
  const price = Number(value);
  if (!Number.isInteger(price) || price < 0 || price > MAX_AMOUNT) throw new ValidationError("price must be an amount");
  return price;
};

/** Only the given fields change. */
export async function updateClient({ organizationId, data, req = null }) {
  await findOrganization(organizationId);
  const billing = {};
  if (data.price !== undefined) billing.price = asPrice(data.price);
  if (data.paidUntil !== undefined) billing.paidUntil = asDay(data.paidUntil, "paidUntil");
  if (data.limits !== undefined) billing.limits = asLimits(data.limits);
  if (data.paused !== undefined) billing.pausedAt = asBoolean(data.paused, "paused") ? new Date() : null;
  if (data.note !== undefined) billing.note = asString(data.note ?? "", "note", { max: 4000 }) || null;
  if (data.disabled !== undefined) {
    if (!Array.isArray(data.disabled) || data.disabled.some((entry) => !FEATURES.includes(entry))) {
      throw new ValidationError(`disabled may hold: ${FEATURES.join(", ")}`);
    }
    billing.disabled = [...new Set(data.disabled)];
  }
  const calls = Object.fromEntries(
    ["callsAllowed", "callsStrict"].filter((name) => data[name] !== undefined).map((name) => [name, asBoolean(data[name], name)]),
  );
  const plan = data.plan === undefined ? undefined : asEnum(data.plan, "plan", Object.keys(PLANS), { required: true });
  const accountType =
    data.accountType === undefined
      ? undefined
      : asEnum(data.accountType, "accountType", Object.values(ACCOUNT_TYPE), { required: true });

  await prisma.$transaction(async (tx) => {
    if (plan) await tx.organization.update({ where: { id: organizationId }, data: { plan } });
    if (accountType) {
      // The last AI test was made with other keys, so it no longer says anything.
      await tx.$executeRaw`
        UPDATE "Organization"
        SET "accountType" = ${accountType}, "settings" = COALESCE("settings", '{}'::jsonb) - 'aiTestFailed', "updatedAt" = now()
        WHERE "id" = ${organizationId}`;
    }
    if (Object.keys(calls).length) {
      await tx.$executeRaw`
        UPDATE "Organization"
        SET "settings" = COALESCE("settings", '{}'::jsonb) || ${JSON.stringify(calls)}::jsonb, "updatedAt" = now()
        WHERE "id" = ${organizationId}`;
    }
    if (Object.keys(billing).length) {
      await tx.organizationBilling.upsert({
        where: { organizationId },
        create: { organizationId, ...billing },
        update: billing,
      });
    }
  });
  await audit(req, "client_updated", organizationId, { fields: Object.keys(data), plan, accountType });
  return getClient({ organizationId });
}

export async function addPayment({ organizationId, data, req }) {
  const payment = await recordPayment({ organizationId, data, recordedBy: req.auth.user.email });
  await audit(req, "payment_recorded", organizationId, { paymentId: payment.id, amount: payment.amount, kind: payment.kind });
  return getClient({ organizationId });
}

export async function removePayment({ organizationId, paymentId, req }) {
  await voidPayment({ organizationId, paymentId });
  await audit(req, "payment_removed", organizationId, { paymentId });
  return getClient({ organizationId });
}

/** Payments that businesses say they made. */
export const getPaymentRequests = () => listPaymentRequests();

export const getWaitingCount = async () => ({ waiting: await countWaiting() });

export async function approveRequest({ id, data, req }) {
  const payment = await approvePaymentRequest({ id, data, decidedBy: req.auth.user.email });
  await audit(req, "payment_approved", payment.organizationId, { requestId: id, paymentId: payment.id, amount: payment.amount, kind: payment.kind });
  return listPaymentRequests();
}

export async function rejectRequest({ id, data, req }) {
  const request = await rejectPaymentRequest({ id, data, decidedBy: req.auth.user.email });
  await audit(req, "payment_rejected", request.organizationId, { requestId: id });
  return listPaymentRequests();
}

export async function adjustCredits({ organizationId, data, req }) {
  await findOrganization(organizationId);
  const amount = Number(data.amount);
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 10_000_000) {
    throw new ValidationError("amount must be a whole number, but not 0");
  }
  const note = asString(data.note, "note", { max: 200 }) || null;
  await changeCredits({ organizationId, amount, kind: "correction", note });
  await audit(req, "credits_changed", organizationId, { amount, note });
  return getClient({ organizationId });
}

/** Block or allow a login, or sign it out everywhere. */
export async function updateClientUser({ organizationId, userId, data, req }) {
  const user = await prisma.user.findFirst({ where: { id: userId, organizationId } });
  if (!user) throw new NotFoundError("Person not found");
  if (user.isOperator) throw new ValidationError("This person runs the service. Remove that first.");
  const isActive = data.isActive === undefined ? undefined : asBoolean(data.isActive, "isActive");
  if (isActive === undefined && data.signOut !== true) throw new ValidationError("Nothing to change");
  await prisma.user.update({ where: { id: user.id }, data: { isActive, sessionVersion: { increment: 1 } } });
  await audit(req, "user_updated", organizationId, { userId, isActive, signOut: data.signOut === true });
  return getClient({ organizationId });
}

export async function getPlatform() {
  const [plans, platform, operators] = await Promise.all([
    listPlans(),
    getPlatformSetting(),
    prisma.user.findMany({
      where: { isOperator: true },
      select: { id: true, name: true, email: true, organization: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return { ...platform, plans, operators, ai: { ready: Boolean(env.ai.apiKey) && env.ai.provider !== "mock", model: env.ai.model } };
}

export async function updatePlan({ name, data, req }) {
  if (!Object.hasOwn(PLANS, name)) throw new NotFoundError("Plan not found");
  const current = (await listPlans()).find((plan) => plan.name === name);
  const limits = { ...current.limits, ...(data.limits === undefined ? {} : asLimits(data.limits)) };
  const price = data.price === undefined ? current.price : asPrice(data.price);
  await prisma.plan.upsert({ where: { name }, create: { name, price, limits }, update: { price, limits } });
  await audit(req, "plan_updated", null, { plan: name, price, limits });
  return getPlatform();
}

export async function updatePlatform({ data, req }) {
  const values = {};
  if (data.howToPay !== undefined) values.howToPay = asString(data.howToPay ?? "", "howToPay", { max: 2000 }) || null;
  if (data.creditPrice !== undefined) {
    values.creditPrice = asPrice(data.creditPrice);
    if (values.creditPrice === 0) throw new ValidationError("A credit cannot cost 0. Leave it empty to stop selling credits.");
  }
  if (data.currency !== undefined) {
    const currency = asString(data.currency, "currency", { required: true, max: 3 }).toUpperCase();
    if (!Intl.supportedValuesOf("currency").includes(currency)) throw new ValidationError("currency is not known");
    values.currency = currency;
  }
  await prisma.platformSetting.upsert({ where: { id: 1 }, create: { id: 1, ...values }, update: values });
  await audit(req, "platform_updated", null, { fields: Object.keys(values) });
  return getPlatform();
}

/** Someone with a login already becomes, or stops being, a person who runs the service. */
export async function setOperator({ email, isOperator, req = null }) {
  const address = asString(email, "email", { required: true, max: 200 }).toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: address } });
  if (!user) throw new NotFoundError("Nobody signs in with that email yet. They need an account first.");
  if (!isOperator && req?.auth?.userId === user.id) throw new ValidationError("You cannot remove yourself");
  await prisma.user.update({ where: { id: user.id }, data: { isOperator } });
  await audit(req, isOperator ? "operator_added" : "operator_removed", null, { userId: user.id });
  return getPlatform();
}

/** Prove that our own AI key and model still work. */
export async function testPlatformAi() {
  const { text } = await chatCompletion({
    messages: [{ role: "user", content: "Reply with the single word OK." }],
    maxTokens: 64,
    temperature: 0,
    retrySlow: false,
  });
  return { ok: true, model: env.ai.model, text };
}
