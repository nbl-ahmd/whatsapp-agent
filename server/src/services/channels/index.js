import { getCredits } from "../billing/credits.js";
import { isSwitchedOff } from "../plans/index.js";
import { prisma } from "../../db/prisma.js";
import { env } from "../../config/env.js";
import { recordAudit } from "../../lib/audit.js";
import { CHANNEL } from "../../lib/constants.js";
import { NotFoundError, ValidationError } from "../../lib/errors.js";
import { canSpeak } from "../ai/speech.js";
import { getAiConfig } from "../settings/index.js";

/**
 * What runs on each channel. One set of switches per channel, stored on the
 * organization and enforced where the work happens, not only in the screens.
 */

const SWITCHES = Object.freeze({
  [CHANNEL.WHATSAPP]: ["ai", "automations", "voiceReplies", "calls"],
  [CHANNEL.INSTAGRAM]: ["ai", "automations", "comments"],
});

/** These cost extra, so somebody has to choose them. */
const OFF_UNTIL_CHOSEN = new Set(["voiceReplies", "calls"]);

/** Any other switch nobody has touched is on, which is how channels behaved before. */
function switchesFrom(settings, channel) {
  const saved = settings?.channels?.[channel] ?? {};
  return Object.fromEntries(SWITCHES[channel].map((key) => [key, OFF_UNTIL_CHOSEN.has(key) ? saved[key] === true : saved[key] !== false]));
}

function requireChannel(channel) {
  if (!Object.hasOwn(SWITCHES, channel)) throw new NotFoundError("Channel not found");
  return channel;
}

export async function getChannelSwitches({ organizationId, channel }) {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { settings: true },
  });
  return switchesFrom(organization?.settings, requireChannel(channel));
}

export async function updateChannelSwitches({ organizationId, channel, data = {}, req = null }) {
  requireChannel(channel);
  const changes = Object.entries(data ?? {});
  if (changes.length === 0) throw new ValidationError("No switches to change");
  for (const [key, value] of changes) {
    if (!SWITCHES[channel].includes(key)) {
      throw new ValidationError(`switch must be one of: ${SWITCHES[channel].join(", ")}`);
    }
    if (typeof value !== "boolean") throw new ValidationError(`${key} must be true or false`);
  }

  const updated = await prisma.$transaction(async (tx) => {
    // Locked, so two switches flipped together do not undo each other.
    await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE`;
    const { settings } = await tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { settings: true },
    });
    const next = {
      ...(settings ?? {}),
      channels: {
        ...(settings?.channels ?? {}),
        [channel]: { ...switchesFrom(settings, channel), ...Object.fromEntries(changes) },
      },
    };
    await tx.organization.update({ where: { id: organizationId }, data: { settings: next } });
    return next;
  });

  await recordAudit({
    organizationId,
    action: "channel.switched",
    entityType: "Organization",
    entityId: organizationId,
    metadata: { channel, ...Object.fromEntries(changes) },
    req,
  });
  return switchesFrom(updated, channel);
}

/** Everything the two channel pages show at the top. */
export async function getChannelOverview({ organizationId }) {
  const [organization, numbers, accounts, rules, waiting, ai, activeAgents] = await Promise.all([
    prisma.organization.findUnique({ where: { id: organizationId }, select: { accountType: true, settings: true } }),
    prisma.whatsAppPhoneNumber.findMany({
      where: { organizationId, status: { not: "DISCONNECTED" } },
      select: { displayPhoneNumber: true, providerMode: true, status: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.instagramAccount.findMany({
      where: { organizationId },
      select: { username: true, status: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.automation.findMany({
      where: { organizationId, isActive: true, name: { not: { startsWith: "[system]" } } },
      select: { channel: true, trigger: true },
    }),
    prisma.conversation.groupBy({
      by: ["channel"],
      where: { organizationId, mode: "human", status: { not: "closed" } },
      _count: { _all: true },
    }),
    getAiConfig({ organizationId }),
    prisma.aIAgent.count({ where: { organizationId, isActive: true } }),
  ]);

  const credits = ai.modelFixed ? await getCredits(organizationId) : null;
  const waitingOn = (channel) => waiting.find((row) => row.channel === channel)?._count._all ?? 0;
  const rulesOn = (channel) =>
    rules.filter(
      (rule) => rule.trigger !== "COMMENT_RECEIVED" && (rule.channel === null || rule.channel === channel),
    ).length;

  return {
    ai: {
      ready: ai.ready,
      // Asked for our AI, not switched on yet: nothing the business can do about it.
      waiting: !ai.ready && organization?.accountType === "byok" && Boolean(organization.settings?.aiRequestedAt),
      activeAgent: activeAgents > 0,
      // Switched off by the operator, or out of credits: the AI does not answer.
      switchedOff: await isSwitchedOff(organizationId, "ai"),
      credits: credits && { left: credits.left, low: credits.low },
      canSpeak: canSpeak(ai),
    },
    whatsapp: {
      connected: numbers.length > 0,
      live: numbers.some((number) => number.providerMode === "meta"),
      accounts: numbers.map((number) => ({
        label: number.displayPhoneNumber,
        status: number.status,
        simulator: number.providerMode === "simulator",
      })),
      switches: switchesFrom(organization?.settings, CHANNEL.WHATSAPP),
      activeRules: rulesOn(CHANNEL.WHATSAPP),
      callsReady: Boolean(env.calls.mediaUrl && env.calls.mediaSecret && organization?.settings?.callsAllowed === true),
      waitingForPerson: waitingOn(CHANNEL.WHATSAPP),
    },
    instagram: {
      connected: accounts.some((account) => account.status === "connected"),
      live: accounts.some((account) => account.status === "connected"),
      accounts: accounts.map((account) => ({ label: `@${account.username}`, status: account.status })),
      switches: switchesFrom(organization?.settings, CHANNEL.INSTAGRAM),
      activeRules: rulesOn(CHANNEL.INSTAGRAM),
      activeCommentRules: rules.filter((rule) => rule.trigger === "COMMENT_RECEIVED").length,
      waitingForPerson: waitingOn(CHANNEL.INSTAGRAM),
    },
  };
}
