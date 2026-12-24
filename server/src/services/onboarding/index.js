import { prisma } from "../../db/prisma.js";
import { getChannelOverview } from "../channels/index.js";

/**
 * The setup checklist. Every step is read from what is really there, so it can
 * never say "done" for something that does not work yet.
 */
export async function getOnboarding({ organizationId }) {
  const [organization, channels, knowledge, inbound] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: organizationId },
      select: { accountType: true, managedRequestedAt: true, settings: true },
    }),
    getChannelOverview({ organizationId }),
    prisma.knowledgeDoc.count({ where: { organizationId } }),
    prisma.message.findFirst({
      where: { organizationId, direction: "inbound" },
      select: { id: true },
    }),
  ]);

  const { ai, whatsapp, instagram } = channels;
  const answering = (channel) =>
    channel.connected &&
    ((channel.switches.ai && ai.activeAgent && ai.ready) ||
      (channel.switches.automations && channel.activeRules > 0) ||
      Boolean(channel.switches.comments && channel.activeCommentRules > 0));

  const steps = [
    { id: "connect", done: whatsapp.connected || instagram.connected },
    { id: "ai", done: ai.ready },
    { id: "knowledge", done: knowledge > 0 },
    { id: "replies", done: answering(whatsapp) || answering(instagram) },
    { id: "message", done: Boolean(inbound) },
  ];

  return {
    accountType: organization?.accountType ?? "byok",
    managedRequestedAt: organization?.managedRequestedAt ?? null,
    dismissed: organization?.settings?.onboardingDismissed === true,
    complete: steps.every((step) => step.done),
    steps,
  };
}

export async function dismissOnboarding({ organizationId, dismissed }) {
  await prisma.$executeRaw`
    UPDATE "Organization"
    SET "settings" = COALESCE("settings", '{}'::jsonb) || jsonb_build_object('onboardingDismissed', ${Boolean(dismissed)}::boolean)
    WHERE "id" = ${organizationId}
  `;
  return getOnboarding({ organizationId });
}
