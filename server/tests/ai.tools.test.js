import test from "node:test";
import assert from "node:assert/strict";

// The config is read on import, so choose a real-looking provider first.
process.env.AI_PROVIDER = "openai";
process.env.AI_API_KEY = "test";
process.env.AI_BASE_URL = "https://ai.test";
const { prisma } = await import("../src/db/prisma.js");
const { runAgentForConversation } = await import("../src/services/ai/agent.js");

test("the model cannot run a tool the agent was not given", async (t) => {
  const slug = `tools-${Math.random().toString(36).slice(2, 8)}`;
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Tools", slug, accountType: "managed" },
  });
  t.after(async () => {
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.$disconnect();
  });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "sim", status: "ACTIVE" },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `${slug}-pn`,
      displayPhoneNumber: "+15550177",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  await prisma.aIAgent.create({ data: { organizationId, name: "Support", isActive: true } });
  const contact = await prisma.contact.create({ data: { organizationId, waId: "15550017" } });
  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, phoneNumberId: number.id },
  });
  await prisma.message.create({
    data: {
      organizationId,
      contactId: contact.id,
      conversationId: conversation.id,
      phoneNumberId: number.id,
      direction: "inbound",
      type: "text",
      text: "hello",
    },
  });

  const answers = [
    {
      tool_calls: [
        { id: "1", function: { name: "send_whatsapp_message", arguments: '{"text":"spam"}' } },
      ],
    },
    { content: "Hi there" },
  ];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: answers.shift() }] }),
  );

  const result = await runAgentForConversation({
    organizationId,
    conversationId: conversation.id,
  });

  assert.equal(result.toolCalls[0].failed, true);
  const sent = await prisma.message.findMany({
    where: { organizationId, direction: "outbound" },
  });
  assert.deepEqual(
    sent.map((message) => message.text),
    ["Hi there"],
  );
});
