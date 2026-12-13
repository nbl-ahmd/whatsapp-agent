import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { chatCompletion } from "../src/services/ai/provider.js";
import { upsertContact } from "../src/services/contacts/service.js";

const config = { provider: "openai", apiKey: "k", baseUrl: "https://ai.test", model: "m" };

after(async () => {
  await prisma.$disconnect();
});

function reply(body, status = 200) {
  return async () => new Response(JSON.stringify(body), { status });
}

test("tool calls keep the provider's extra content for the next turn", async () => {
  const extra = { google: { thought_signature: "sig" } };
  const result = await chatCompletion({
    messages: [],
    config,
    fetchImpl: reply({
      choices: [
        { message: { tool_calls: [{ id: "1", function: { name: "t" }, extra_content: extra }] } },
      ],
    }),
  });
  assert.deepEqual(result.toolCalls[0].extraContent, extra);
});

test("array-shaped provider errors keep their message", async () => {
  await assert.rejects(
    chatCompletion({
      messages: [],
      config,
      fetchImpl: reply([{ error: { message: "missing thought_signature" } }], 400),
    }),
    /missing thought_signature/,
  );
});

test("a typed number and Meta's wa_id are the same contact", async (t) => {
  const organization = await prisma.organization.create({
    data: { name: "Contact Org", slug: `contact-${Math.random().toString(36).slice(2, 8)}` },
  });
  t.after(() => prisma.organization.delete({ where: { id: organization.id } }));
  const typed = await upsertContact({
    organizationId: organization.id,
    waId: "+91 00000-00001",
    phone: "+91 00000-00001",
  });
  const inbound = await upsertContact({ organizationId: organization.id, waId: "910000000001" });
  assert.equal(typed.id, inbound.id);
  assert.equal(typed.phone, "910000000001");
});
