import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { ValidationError } from "../../lib/errors.js";
import { validateWorkflow } from "../automation/schema.js";
import { assertWithinPlan } from "../plans/index.js";
import { ensureOrganizationTools } from "../tools/index.js";
import { QUICK_STARTS } from "./content.js";

/**
 * Quick-starts. Everything they add is switched off, and something with the same name
 * is left exactly as it is, so adding one twice or over your own work changes nothing.
 */

async function taken({ organizationId, client = prisma }) {
  const names = { where: { organizationId }, select: { name: true } };
  const [agents, rules, docs] = await Promise.all([
    client.aIAgent.findMany(names),
    client.automation.findMany(names),
    client.knowledgeDoc.findMany({ where: { organizationId }, select: { title: true } }),
  ]);
  return {
    agents: new Set(agents.map(({ name }) => name)),
    rules: new Set(rules.map(({ name }) => name)),
    docs: new Set(docs.map(({ title }) => title)),
  };
}

/** What each one would add, in full, and what is already there. */
export async function listQuickStarts({ organizationId }) {
  const have = await taken({ organizationId });
  return Object.entries(QUICK_STARTS).map(([key, { label, description, form, agent, rules, knowledge }]) => ({
    key,
    label,
    description,
    form,
    items: [
      { kind: "agent", name: agent.name, text: agent.systemPrompt, exists: have.agents.has(agent.name) },
      ...rules.map(({ name, description: text, words }) => ({ kind: "rule", name, text: `${text} Words: ${words}.`, exists: have.rules.has(name) })),
      ...knowledge.map(({ title, body }) => ({ kind: "knowledge", name: title, text: body, exists: have.docs.has(title) })),
    ],
  }));
}

export async function applyQuickStart({ organizationId, key, userId = null, req = null }) {
  const chosen = Object.hasOwn(QUICK_STARTS, key ?? "") ? QUICK_STARTS[key] : null;
  if (!chosen) throw new ValidationError(`Choose one of: ${Object.keys(QUICK_STARTS).join(", ")}`);
  const tools = await ensureOrganizationTools({ organizationId });
  const have = await taken({ organizationId });
  const rules = chosen.rules.filter(({ name }) => !have.rules.has(name));
  if (rules.length) await assertWithinPlan(organizationId, "automations", rules.length);

  const added = await prisma.$transaction(async (tx) => {
    let agents = 0;
    if (!have.agents.has(chosen.agent.name)) {
      const { tools: wanted, ...agent } = chosen.agent;
      await tx.aIAgent.create({
        data: {
          ...agent,
          organizationId,
          model: "",
          temperature: 0.3,
          isActive: false,
          tools: { connect: tools.filter(({ name }) => wanted.includes(name)).map(({ id }) => ({ id })) },
        },
      });
      agents = 1;
    }
    const made = await tx.automation.createMany({
      data: rules.map(({ name, description, words, note }) => ({
        organizationId,
        name,
        description,
        isActive: false,
        ...validateWorkflow({
          trigger: "MESSAGE_RECEIVED",
          conditions: [{ type: "contains_any", value: words }],
          actions: [{ type: "handoff_human", note }],
        }),
      })),
      skipDuplicates: true,
    });
    const docs = await tx.knowledgeDoc.createMany({
      data: chosen.knowledge.map((doc) => ({ ...doc, organizationId, isActive: false })),
      skipDuplicates: true,
    });
    return { agents, rules: made.count, knowledge: docs.count };
  });

  await recordAudit({
    organizationId,
    userId,
    action: "quick_start.added",
    entityType: "Organization",
    entityId: organizationId,
    metadata: { key, ...added },
    req,
  });
  return { added };
}
