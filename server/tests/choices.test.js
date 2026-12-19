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

test("choices are trimmed, unique, short and at most three", () => {
  assert.deepEqual(normalizeChoices([" Automation ", "automation", "", "Campaigns", "Pricing", "More"]), [
    "Automation",
    "Campaigns",
    "Pricing",
  ]);
  assert.deepEqual(normalizeChoices(["A very long option title indeed"]), ["A very long option t"]);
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
