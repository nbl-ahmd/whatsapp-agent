import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { createApiKey, organizationForApiKey, revokeApiKey } from "../src/services/auth/apiKeys.js";
import { runAutomationsForEvent } from "../src/services/automation/engine.js";

const slug = `keys-${Math.random().toString(36).slice(2, 8)}`;

after(async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: slug } } });
  await prisma.$disconnect();
});

const org = (suffix) =>
  prisma.organization.create({ data: { name: "Keys", slug: `${slug}-${suffix}` } });

test("a key belongs to one organization and stops working once revoked", async () => {
  const [mine, other] = [await org("a"), await org("b")];
  const created = await createApiKey({ organizationId: mine.id, name: "crm" });

  const stored = await prisma.apiKey.findUnique({ where: { id: created.id } });
  assert.ok(!JSON.stringify(stored).includes(created.key));
  assert.equal(await organizationForApiKey(created.key), mine.id);

  await assert.rejects(revokeApiKey({ organizationId: other.id, id: created.id }), /not found/);
  await revokeApiKey({ organizationId: mine.id, id: created.id });
  assert.equal(await organizationForApiKey(created.key), null);
});

test("sending without a session or a valid key is refused", async () => {
  const server = createApp().listen(0);
  try {
    for (const headers of [{}, { "x-api-key": "wak_nope" }, { "x-test-api-key": "anything" }]) {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/whatsapp/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ to: "1", text: "x", organizationId: "someone" }),
      });
      assert.equal(res.status, 401);
    }
  } finally {
    server.close();
  }
});

test("redelivering an event does not run an automation twice", async () => {
  const organization = await org("c");
  const organizationId = organization.id;
  await prisma.automation.create({
    data: {
      organizationId,
      name: "once",
      trigger: "MESSAGE_RECEIVED",
      conditions: [],
      actions: [],
      isActive: true,
    },
  });
  const event = { type: "MESSAGE_RECEIVED", messageId: `${slug}-m1`, text: "hi" };

  await runAutomationsForEvent({ organizationId, event });
  await runAutomationsForEvent({ organizationId, event });

  assert.equal(await prisma.automationRun.count({ where: { organizationId } }), 1);
});
