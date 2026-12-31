import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { NotFoundError } from "../../lib/errors.js";
import { asTimezone } from "../../lib/timezone.js";
import { ensureOrganizationTools } from "../tools/index.js";

export const descriptor = Object.freeze({
  name: "organizations",
  phase: 1,
  description: "Organization profile, team and tenant-level settings.",
});

const DEFAULT_SYSTEM_PROMPT = [
  "You are the messaging assistant for {{organization}}.",
  "Answer in the customer's language, keep replies short and friendly, and never invent order, stock or pricing details.",
  "Use the tools you have to look up or change the customer's record.",
  "If the customer asks for a human, is upset, or you are unsure, call handoff_to_human.",
].join(" ");

/**
 * Give a brand-new organization a working starting point: the built-in tools,
 * an AI agent connected to them, and two disabled example automations that show
 * the JSON workflow shape.
 */
export async function bootstrapOrganizationDefaults({ organizationId }) {
  const tools = await ensureOrganizationTools({ organizationId });

  const existingAgent = await prisma.aIAgent.findFirst({ where: { organizationId } });
  if (!existingAgent) {
    await prisma.aIAgent.create({
      data: {
        organizationId,
        name: "Support assistant",
        description: "First responder for every inbound message.",
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        // Blank follows the organization's own model, whichever provider it uses.
        model: "",
        temperature: 0.3,
        isActive: true,
        tools: { connect: tools.map((tool) => ({ id: tool.id })) },
      },
    });
  }

  const examples = [
    {
      name: "Welcome new contacts",
      description: "Greets a contact the first time they start a conversation.",
      trigger: "CONVERSATION_STARTED",
      conditions: [{ type: "contact_tag", operator: "not_has", value: "welcomed" }],
      actions: [
        { type: "send_message", text: "Hi {{contact.name}}, thanks for messaging us! How can we help?" },
        { type: "add_tag", tag: "welcomed" },
      ],
    },
    {
      name: "Refund requests to a human",
      description: "Routes messages that mention a refund to the team inbox.",
      trigger: "MESSAGE_RECEIVED",
      conditions: [{ type: "contains", value: "refund" }],
      actions: [
        { type: "handoff_human", note: "Asks about a refund" },
      ],
    },
  ];

  for (const example of examples) {
    await prisma.automation.upsert({
      where: { organizationId_name: { organizationId, name: example.name } },
      update: {},
      create: {
        organizationId,
        name: example.name,
        description: example.description,
        trigger: example.trigger,
        conditions: example.conditions,
        actions: example.actions,
        isActive: false,
      },
    });
  }

  await recordAudit({
    organizationId,
    actorType: "system",
    action: "organization.bootstrapped",
    entityType: "Organization",
    entityId: organizationId,
    metadata: { tools: tools.length },
  });
}

export async function getOrganization({ organizationId }) {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    include: { _count: { select: { users: true, contacts: true, conversations: true, messages: true } } },
  });

  if (!organization) throw new NotFoundError("Organization not found");
  return organization;
}

/**
 * Join the list for a managed account. This only records the wish: the operator
 * decides, because a managed account runs on the platform's own keys.
 */
export async function requestManagedAccount({ organizationId, req = null }) {
  const { count } = await prisma.organization.updateMany({
    where: { id: organizationId, managedRequestedAt: null },
    data: { managedRequestedAt: new Date() },
  });
  if (!count) return;
  await recordAudit({
    organizationId,
    action: "organization.managed_requested",
    entityType: "Organization",
    entityId: organizationId,
    req,
  });
}

/** Ask for our AI on the business's own Meta app. The operator decides here too. */
export async function requestIncludedAi({ organizationId, req = null }) {
  const count = await prisma.$executeRaw`
    UPDATE "Organization"
    SET "settings" = COALESCE("settings", '{}'::jsonb) || jsonb_build_object('aiRequestedAt', ${new Date().toISOString()}::text)
    WHERE "id" = ${organizationId} AND "accountType" = 'byok'
      AND COALESCE("settings", '{}'::jsonb)->>'aiRequestedAt' IS NULL
  `;
  if (!count) return;
  await recordAudit({
    organizationId,
    action: "organization.ai_requested",
    entityType: "Organization",
    entityId: organizationId,
    req,
  });
}

export async function updateOrganization({ organizationId, data, req = null }) {
  const organization = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!organization) throw new NotFoundError("Organization not found");

  const timezone = data.timezone === undefined ? undefined : asTimezone(data.timezone);
  const changes = {
    ...(timezone === undefined ? {} : { timezone }),
    ...(data.waitingEmails === undefined ? {} : { waitingEmails: data.waitingEmails }),
  };
  const updated = await prisma.$transaction(async (tx) => {
    // Locked, because the channel switches live in the same settings.
    await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE`;
    const { settings } = await tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { settings: true },
    });
    return tx.organization.update({
      where: { id: organizationId },
      data: {
        name: data.name,
        settings: Object.keys(changes).length ? { ...(settings ?? {}), ...changes } : undefined,
      },
    });
  });

  await recordAudit({
    organizationId,
    action: "organization.updated",
    entityType: "Organization",
    entityId: organizationId,
    metadata: { fields: Object.keys(data).filter((key) => data[key] !== undefined) },
    req,
  });

  return updated;
}
