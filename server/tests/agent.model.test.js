import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { createAgent, updateAgent } from "../src/services/ai/agents.js";

after(async () => {
  await prisma.$disconnect();
});

test("clearing an agent's model saves it as blank", async (t) => {
  const organization = await prisma.organization.create({
    data: { name: "Model Org", slug: `model-${Math.random().toString(36).slice(2, 8)}` },
  });
  t.after(() => prisma.organization.delete({ where: { id: organization.id } }));
  const organizationId = organization.id;

  const agent = await createAgent({ organizationId, name: "A", model: "some-model" });
  const updated = await updateAgent({ organizationId, agentId: agent.id, data: { model: "" } });
  assert.equal(updated.model, "");
});
