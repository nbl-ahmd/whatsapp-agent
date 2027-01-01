import { prisma } from "../../db/prisma.js";
import { ForbiddenError } from "../../lib/errors.js";

/**
 * What each plan allows until the operator changes it on the Plans page. `null`
 * means no limit. Businesses cannot change their own plan.
 *
 * Limits only stop something new. Nothing already set up is switched off.
 */
export const PLANS = Object.freeze({
  trial: { whatsappNumbers: 1, instagramAccounts: 1, teamMembers: 2, automations: 5, monthlyMessages: 500, aiCredits: 500 },
  starter: { whatsappNumbers: 1, instagramAccounts: 1, teamMembers: 3, automations: 10, monthlyMessages: 2000, aiCredits: 2000 },
  growth: { whatsappNumbers: 3, instagramAccounts: 3, teamMembers: 10, automations: 50, monthlyMessages: 10000, aiCredits: 10000 },
  unlimited: { whatsappNumbers: null, instagramAccounts: null, teamMembers: null, automations: null, monthlyMessages: null, aiCredits: null },
});

const LABELS = {
  whatsappNumbers: "WhatsApp numbers",
  instagramAccounts: "Instagram accounts",
  teamMembers: "team members",
  automations: "automations",
  monthlyMessages: "messages this month",
};

export const LIMIT_KEYS = Object.freeze(Object.keys(PLANS.trial));

export function monthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const COUNTERS = {
  // A practice number must not take the place of the real one it prepares for.
  whatsappNumbers: (organizationId) =>
    prisma.whatsAppPhoneNumber.count({
      where: { organizationId, status: { not: "DISCONNECTED" }, providerMode: { not: "simulator" } },
    }),
  instagramAccounts: (organizationId) =>
    prisma.instagramAccount.count({ where: { organizationId, status: { not: "disconnected" } } }),
  teamMembers: (organizationId) => prisma.user.count({ where: { organizationId, isActive: true } }),
  automations: (organizationId) => prisma.automation.count({ where: { organizationId } }),
  monthlyMessages: (organizationId) =>
    prisma.message.count({
      where: {
        organizationId,
        direction: "outbound",
        // What the owner typed on their phone did not go through us.
        origin: null,
        status: { not: "failed" },
        createdAt: { gte: monthStart() },
      },
    }),
};

// Anything unrecognised, such as the old "free" default, gets the smallest plan.
export const planName = (plan) => (Object.hasOwn(PLANS, plan) ? plan : "trial");

export async function planFor(organizationId) {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { plan: true, billing: true },
  });
  const name = planName(organization?.plan);
  const saved = await prisma.plan.findUnique({ where: { name } });
  const billing = organization?.billing ?? null;
  return {
    name,
    price: billing?.price ?? saved?.price ?? null,
    limits: { ...PLANS[name], ...(saved?.limits ?? {}), ...(billing?.limits ?? {}) },
    billing,
  };
}

/** Is this switched off by the operator? A paused business has everything automatic off. */
export async function isSwitchedOff(organizationId, feature) {
  const billing = await prisma.organizationBilling.findUnique({
    where: { organizationId },
    select: { pausedAt: true, disabled: true },
  });
  return Boolean(billing?.pausedAt || billing?.disabled.includes(feature));
}

/** Throw unless the organization may add `adding` more of `key`. */
export async function assertWithinPlan(organizationId, key, adding = 1) {
  const { name, limits, billing } = await planFor(organizationId);
  if (key === "monthlyMessages" && billing?.pausedAt) {
    throw new ForbiddenError("This account is paused, so nothing is sent automatically.");
  }
  if (limits[key] === null) return;
  const used = await COUNTERS[key](organizationId);
  if (used + adding > limits[key]) {
    throw new ForbiddenError(`Your ${name} plan's limit for ${LABELS[key]} is ${limits[key]}. Upgrade to add more.`);
  }
}

export async function getPlanUsage(organizationId) {
  const { name, limits } = await planFor(organizationId);
  const items = await Promise.all(
    Object.keys(LABELS).map(async (key) => ({
      key,
      label: LABELS[key],
      used: await COUNTERS[key](organizationId),
      limit: limits[key],
    })),
  );
  return { plan: name, items };
}

/** Every plan as it is now, with the changes made in Admin. */
export async function listPlans() {
  const saved = new Map((await prisma.plan.findMany()).map((plan) => [plan.name, plan]));
  return Object.entries(PLANS).map(([name, limits]) => ({
    name,
    price: saved.get(name)?.price ?? null,
    limits: { ...limits, ...(saved.get(name)?.limits ?? {}) },
  }));
}
