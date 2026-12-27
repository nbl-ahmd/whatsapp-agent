import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { normalizeChoices, sendToConversation } from "../src/services/messages/outbound.js";
import { executeTool } from "../src/services/tools/registry.js";
import { sendText } from "../src/services/instagram/api.js";

after(async () => {
  await prisma.$disconnect();
});

async function orgFor(t) {
  const organization = await prisma.organization.create({
    data: { name: "Choices Org", slug: `choices-${Math.random().toString(36).slice(2, 8)}` },
  });
  t.after(() => prisma.organization.delete({ where: { id: organization.id } }));
  return organization.id;
}

test("choices are trimmed, unique and short", () => {
  assert.deepEqual(normalizeChoices([" Automation ", "automation", "", "Campaigns", "Pricing", "More"]), [
    "Automation",
    "Campaigns",
    "Pricing",
    "More",
  ]);
  assert.deepEqual(normalizeChoices(["A very long option title indeed"]), ["A very long option"]);
  assert.deepEqual(normalizeChoices(["Garden Cottage (₹5,500)", "Lake View Cottage - ₹7,500"]), [
    "Garden Cottage",
    "Lake View Cottage",
  ]);
  assert.deepEqual(normalizeChoices("nope"), []);
});

test("the offer_choices tool returns clean options and refuses an empty list", async () => {
  const context = { organizationId: "x", conversationId: "y" };
  const result = await executeTool({
    name: "offer_choices",
    args: { choices: ["Pricing", " Demo "] },
    context,
    permissions: ["read"],
  });
  assert.deepEqual(result.choices, ["Pricing", "Demo"]);
  await assert.rejects(
    executeTool({ name: "offer_choices", args: { choices: ["  "] }, context, permissions: ["read"] }),
  );
  await assert.rejects(
    executeTool({ name: "offer_choices", args: { choices: [] }, context, permissions: ["read"] }),
  );
});

test("Instagram quick replies go out as quick_replies on the message", async (t) => {
  let body;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    body = JSON.parse(init.body);
    return Response.json({ message_id: "m1" });
  });
  await sendText({
    igUserId: "1",
    accessToken: "t",
    to: "2",
    text: "What do you need?",
    quickReplies: ["Automation", "Pricing"],
  });
  assert.deepEqual(body.message.quick_replies, [
    { content_type: "text", title: "Automation", payload: "choice:0" },
    { content_type: "text", title: "Pricing", payload: "choice:1" },
  ]);
  await sendText({ igUserId: "1", accessToken: "t", to: "2", text: "plain" });
  assert.equal("quick_replies" in body.message, false);
});

test("a WhatsApp reply with choices is stored as a button message", async (t) => {
  const organizationId = await orgFor(t);
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "sim", status: "ACTIVE" },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `choices-${Math.random().toString(36).slice(2, 8)}`,
      displayPhoneNumber: "+15550177",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  const contact = await prisma.contact.create({ data: { organizationId, waId: "15550017" } });
  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, phoneNumberId: number.id },
  });

  const { message } = await sendToConversation({
    organizationId,
    conversation,
    contact,
    text: "What do you need?",
    choices: ["Automation", "Pricing"],
  });
  assert.equal(message.type, "interactive");
  assert.equal(message.text, "What do you need?");

  const plain = await sendToConversation({ organizationId, conversation, contact, text: "Thanks!" });
  assert.equal(plain.message.type, "text");

  const tooLong = await sendToConversation({
    organizationId,
    conversation,
    contact,
    text: "x".repeat(1100),
    choices: ["Pricing"],
  });
  assert.equal(tooLong.message.type, "text");
});

test("an Instagram reply with choices sends quick replies under the last part", async (t) => {
  const organizationId = await orgFor(t);
  const account = await prisma.instagramAccount.create({
    data: {
      organizationId,
      igUserId: `ch-${Math.random().toString(36).slice(2, 10)}`,
      username: "ch",
      accessToken: encryptSecret("token"),
    },
  });
  const contact = await prisma.contact.create({
    data: { organizationId, waId: `ig-ch-${Math.random().toString(36).slice(2, 8)}`, instagramId: "555" },
  });
  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, channel: "instagram", instagramAccountId: account.id },
  });
  await prisma.message.create({
    data: {
      organizationId,
      contactId: contact.id,
      conversationId: conversation.id,
      instagramAccountId: account.id,
      direction: "inbound",
      type: "text",
      text: "hi",
    },
  });

  const bodies = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ message_id: `m${bodies.length}` });
  });
  await sendToConversation({
    organizationId,
    conversation,
    contact,
    text: `${"word ".repeat(260)}end`,
    choices: ["Automation", "Pricing"],
  });

  assert.ok(bodies.length >= 2);
  assert.equal("quick_replies" in bodies[0].message, false);
  assert.equal(bodies.at(-1).message.quick_replies.length, 2);
});

test("opening buttons show on a first reply or a bare greeting, never mid-conversation", async () => {
  const { openingChoicesFor } = await import("../src/services/ai/agent.js");
  const agent = { settings: { openingChoices: ["Automation", "Pricing"] } };
  const inbound = { direction: "inbound" };
  const outbound = { direction: "outbound" };

  assert.deepEqual(openingChoicesFor({ agent, history: [inbound], triggerText: "what do you do" }), [
    "Automation",
    "Pricing",
  ]);
  assert.deepEqual(openingChoicesFor({ agent, history: [inbound, outbound, inbound], triggerText: "Hi!" }), [
    "Automation",
    "Pricing",
  ]);
  assert.deepEqual(
    openingChoicesFor({ agent, history: [inbound, outbound, inbound], triggerText: "how much is it" }),
    [],
  );
  assert.deepEqual(openingChoicesFor({ agent: { settings: null }, history: [inbound], triggerText: "hi" }), []);
});

test("an agent stores its opening buttons, trimmed and capped at three", async (t) => {
  const { createAgent, updateAgent } = await import("../src/services/ai/agents.js");
  const organizationId = await orgFor(t);
  const agent = await createAgent({ organizationId, name: "A", openingChoices: ["Pricing"] });
  assert.deepEqual(agent.settings.openingChoices, ["Pricing"]);

  const updated = await updateAgent({
    organizationId,
    agentId: agent.id,
    data: { openingChoices: [" Automation ", "Campaigns"] },
  });
  assert.deepEqual(updated.settings.openingChoices, ["Automation", "Campaigns"]);

  const untouched = await updateAgent({ organizationId, agentId: agent.id, data: { description: "x" } });
  assert.deepEqual(untouched.settings.openingChoices, ["Automation", "Campaigns"]);

  await assert.rejects(
    updateAgent({ organizationId, agentId: agent.id, data: { openingChoices: ["a", "b", "c", "d"] } }),
    /at most 3/,
  );
  const cleared = await updateAgent({ organizationId, agentId: agent.id, data: { openingChoices: [] } });
  assert.deepEqual(cleared.settings.openingChoices, []);
});

test("the agent answers a greeting with the configured opening buttons", async (t) => {
  const { runAgentForConversation } = await import("../src/services/ai/agent.js");
  const organizationId = await orgFor(t);
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "sim", status: "ACTIVE" },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `open-${Math.random().toString(36).slice(2, 8)}`,
      displayPhoneNumber: "+15550188",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  await prisma.aIAgent.create({
    data: {
      organizationId,
      name: "Front",
      isActive: true,
      settings: { openingChoices: ["Automation", "Pricing"] },
    },
  });
  const contact = await prisma.contact.create({ data: { organizationId, waId: "15550018" } });
  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, phoneNumberId: number.id },
  });
  const inbound = await prisma.message.create({
    data: {
      organizationId,
      contactId: contact.id,
      conversationId: conversation.id,
      phoneNumberId: number.id,
      direction: "inbound",
      type: "text",
      text: "hi",
    },
  });

  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: "Hello! What do you need?" } }] }),
  );
  const result = await runAgentForConversation({
    organizationId,
    conversationId: conversation.id,
    triggerMessageId: inbound.id,
  });

  assert.equal(result.replied, true);
  const sent = await prisma.message.findMany({ where: { organizationId, direction: "outbound" } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "interactive");
});
