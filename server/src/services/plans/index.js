import { prisma } from "../../db/prisma.js";
import { ForbiddenError } from "../../lib/errors.js";

/**
 * What each plan allows. `null` means no limit. Businesses cannot change their
 * own plan; the operator sets it with `npm run plan:set`.
 *
 * Limits only stop something new. Nothing already set up is switched off.
 */
export const PLANS = Object.freeze({
  trial: { whatsappNumbers: 1, instagramAccounts: 1, teamMembers: 2, automations: 5, monthlyMessages: 500 },
  starter: { whatsappNumbers: 1, instagramAccounts: 1, teamMembers: 3, automations: 10, monthlyMessages: 2000 },
  growth: { whatsappNumbers: 3, instagramAccounts: 3, teamMembers: 10, automations: 50, monthlyMessages: 10000 },
  unlimited: { whatsappNumbers: null, instagramAccounts: null, teamMembers: null, automations: null, monthlyMessages: null },
});

const LABELS = {
  whatsappNumbers: "WhatsApp numbers",
  instagramAccounts: "Instagram accounts",
  teamMembers: "team members",
  automations: "automations",
  monthlyMessages: "messages this month",
};

function monthStart(now = new Date()) {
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
        status: { not: "failed" },
        createdAt: { gte: monthStart() },
      },
    }),
};

async function planFor(organizationId) {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { plan: true },
  });
  // Anything unrecognised, such as the old "free" default, gets the smallest plan.
  const name = Object.hasOwn(PLANS, organization?.plan) ? organization.plan : "trial";
  return { name, limits: PLANS[name] };
}

/** Throw unless the organization may add `adding` more of `key`. */
export async function assertWithinPlan(organizationId, key, adding = 1) {
  const { name, limits } = await planFor(organizationId);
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
