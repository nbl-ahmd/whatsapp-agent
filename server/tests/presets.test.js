import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { FORM_PRESETS } from "../src/services/forms/presets.js";
import { QUICK_STARTS } from "../src/services/presets/content.js";
import { applyQuickStart, listQuickStarts } from "../src/services/presets/index.js";
import { toolNames } from "../src/services/tools/registry.js";

const run = Math.random().toString(36).slice(2, 8);
after(async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `quick-${run}` } } });
  await prisma.$disconnect();
});
const business = (n, data = {}) =>
  prisma.organization.create({ data: { name: "Shop", slug: `quick-${run}-${n}`, ...data } }).then(({ id }) => id);

test("every set names tools and forms that exist", () => {
  for (const { agent, form } of Object.values(QUICK_STARTS)) {
    for (const name of agent.tools) assert.ok(toolNames().includes(name), name);
    assert.ok(FORM_PRESETS[form.preset]);
  }
});

test("a set arrives switched off, once, and changes nothing that is there", async () => {
  for (const [n, key] of Object.keys(QUICK_STARTS).entries()) {
    const organizationId = await business(n);
    const set = QUICK_STARTS[key];
    const mine = { title: set.knowledge[0].title, body: "My own words", isActive: true };
    await prisma.knowledgeDoc.create({ data: { organizationId, ...mine } });
    await prisma.aIAgent.create({ data: { organizationId, name: "Mine", isActive: true } });

    const { added } = await applyQuickStart({ organizationId, key });
    assert.deepEqual(added, { agents: 1, rules: set.rules.length, knowledge: set.knowledge.length - 1 });
    const again = await applyQuickStart({ organizationId, key });
    assert.deepEqual(again.added, { agents: 0, rules: 0, knowledge: 0 });

    const where = { organizationId, isActive: true };
    assert.deepEqual((await prisma.aIAgent.findMany({ where })).map(({ name }) => name), ["Mine"]);
    assert.equal(await prisma.automation.count({ where }), 0);
    assert.deepEqual((await prisma.knowledgeDoc.findMany({ where })).map(({ body }) => body), ["My own words"]);
    const agent = await prisma.aIAgent.findFirst({ where: { organizationId, name: set.agent.name }, include: { tools: true } });
    assert.equal(agent.tools.length, set.agent.tools.length);
    const shown = (await listQuickStarts({ organizationId })).find((entry) => entry.key === key);
    assert.ok(shown.items.every(({ exists }) => exists));
  }
});

test("a full plan adds nothing at all, and an unknown set is refused", async () => {
  const organizationId = await business("full", { plan: "trial", billing: { create: { limits: { automations: 1 } } } });
  await prisma.automation.create({ data: { organizationId, name: "r", trigger: "MESSAGE_RECEIVED", conditions: [], actions: [] } });
  await assert.rejects(applyQuickStart({ organizationId, key: "shop" }), /limit/);
  assert.equal(await prisma.aIAgent.count({ where: { organizationId } }), 0);
  assert.equal(await prisma.knowledgeDoc.count({ where: { organizationId } }), 0);
  await assert.rejects(applyQuickStart({ organizationId, key: "constructor" }), /Choose one of/);
});
