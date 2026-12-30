import test, { after } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "../src/lib/crypto.js";
import { prisma } from "../src/db/prisma.js";
import { MEDICAL_REPLY } from "../src/services/ai/medical.js";
import { updateChannelSwitches } from "../src/services/channels/index.js";
import { listWaiting, setConversationMode } from "../src/services/conversations/service.js";
import { replyToConversation } from "../src/services/messages/reply.js";
import { updateCredentialSettings } from "../src/services/settings/index.js";
import { processInboundMessage } from "../src/services/webhooks/process.js";
import { processInboundEvent } from "../src/services/workers/index.js";

/** Photos and files, blue ticks and typing, and stepping aside for a person. */

process.env.ENCRYPTION_KEY ??= "test-encryption-key";

const GOOGLE = "https://generativelanguage.googleapis.com/v1beta/openai";

after(() => prisma.$disconnect());

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function setup(t, { baseUrl = GOOGLE, channel = "whatsapp", mode = "ai", providerMode = "meta" } = {}) {
  const suffix = Math.random().toString(36).slice(2, 10);
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Natural Org", slug: `natural-${suffix}`, plan: "unlimited" },
  });
  t.after(() => prisma.organization.delete({ where: { id: organizationId } }));
  await updateCredentialSettings({
    organizationId,
    data: { ai: { provider: "openai", apiKey: "ai-key", baseUrl, model: "test-model" } },
  });
  await prisma.aIAgent.create({ data: { organizationId, name: "Agent", systemPrompt: "Be kind.", model: "" } });

  let account;
  if (channel === "whatsapp") {
    const waba = await prisma.whatsAppAccount.create({
      data: { organizationId, name: "A", accessToken: encryptSecret("meta-token"), status: "ACTIVE" },
    });
    const number = await prisma.whatsAppPhoneNumber.create({
      data: {
        organizationId,
        whatsappAccountId: waba.id,
        phoneNumberId: `nat-${suffix}`,
        displayPhoneNumber: "+15550100",
        status: "CONNECTED",
        providerMode,
      },
    });
    account = { phoneNumberId: number.id };
  } else {
    const instagram = await prisma.instagramAccount.create({
      data: { organizationId, igUserId: `nat-${suffix}`, username: "n", accessToken: encryptSecret("ig") },
    });
    account = { instagramAccountId: instagram.id };
  }
  const contact = await prisma.contact.create({
    data: { organizationId, waId: `1555${suffix}`, instagramId: `ig-${suffix}`, name: "Asha" },
  });
  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, channel, mode, unreadCount: 1, lastMessageAt: new Date(), ...account },
  });
  /** Store one incoming message and return its queue event. */
  const receive = async ({ type = "text", text = null, media }) => {
    const message = await prisma.message.create({
      data: {
        organizationId,
        contactId: contact.id,
        conversationId: conversation.id,
        channel,
        direction: "inbound",
        externalMessageId: `wamid.in.${Math.random()}`,
        type,
        text,
        media,
        ...account,
      },
    });
    return {
      message,
      event: {
        organizationId,
        conversationId: conversation.id,
        contactId: contact.id,
        messageId: message.id,
        type: "MESSAGE_RECEIVED",
        text: text ?? media?.caption ?? null,
      },
    };
  };
  const chat = () => prisma.conversation.findUnique({ where: { id: conversation.id } });
  return { organizationId, contact, conversation, receive, chat };
}

const photo = (extra) => ({ type: "image", media: { id: "media-1", type: "image", mime_type: "image/jpeg", ...extra } });

/** `log` keeps the order in which things reached Meta and the AI. */
function fakeNetwork(t, { seen = "A blue cotton shirt, tag says 799.", seenStatus = 200, chat = [], signDelay = 0 } = {}) {
  const log = [];
  const calls = { looks: [], chat: [], downloads: 0, log };
  const answers = [...chat];
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    const url = String(input);
    if (url.includes(":generateContent")) {
      calls.looks.push(JSON.parse(init.body));
      return seenStatus === 200
        ? json({ candidates: [{ content: { parts: [{ text: seen }] } }] })
        : json({ error: { message: "no" } }, seenStatus);
    }
    if (url.endsWith("/chat/completions")) {
      const body = JSON.parse(init.body);
      if (Array.isArray(body.messages.at(-1).content)) {
        calls.looks.push(body);
        return json({ choices: [{ message: { content: seen } }] });
      }
      calls.chat.push(body);
      log.push("think");
      return json({ choices: [{ message: answers.shift() ?? { content: "Yes, we have it." } }] });
    }
    if (url.includes("/media-1")) return json({ url: "https://lookaside.fbsbx.com/file", mime_type: "image/jpeg" });
    if (url.startsWith("https://lookaside.fbsbx.com/")) {
      calls.downloads += 1;
      return new Response(Buffer.from("bytes"), { headers: { "content-type": "application/octet-stream" } });
    }
    if (url.includes("/messages")) {
      const body = JSON.parse(init.body);
      if (body.status === "read" || body.sender_action) {
        if (signDelay) await new Promise((resolve) => setTimeout(resolve, signDelay));
        log.push(body.sender_action ?? (body.typing_indicator ? "read+typing" : "read"));
        calls.sign = body;
        return json({ success: true });
      }
      log.push("send");
      calls.sent = body;
      return json({ messages: [{ id: `wamid.${Math.random()}` }], message_id: `mid.${Math.random()}` });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  return calls;
}

const useTool = (name, args = {}) => ({
  content: "I have passed this to our team.",
  tool_calls: [{ id: `c-${name}`, function: { name, arguments: JSON.stringify(args) } }],
});

test("the AI sees a photo and the words under it, once, and shows it is typing", async (t) => {
  const { receive } = await setup(t);
  const { message, event } = await receive(photo({ caption: "Do you have this in red?" }));
  const calls = fakeNetwork(t);
  assert.equal((await processInboundEvent(event)).ai.replied, true);

  const file = calls.looks[0].contents[0].parts[1].inlineData;
  assert.deepEqual([file.mimeType, Buffer.from(file.data, "base64").toString()], ["image/jpeg", "bytes"]);
  const asked = calls.chat[0].messages.at(-1).content;
  assert.match(asked, /blue cotton shirt.*Do you have this in red\?$/);
  assert.match(calls.chat[0].messages[0].content, /never proves a payment/);
  // Typing and thinking start together; the answer always comes last.
  assert.deepEqual([calls.log.slice(0, 2).sort(), calls.log[2]], [["read+typing", "think"], "send"]);
  assert.equal(calls.sign.message_id, message.externalMessageId);
  assert.deepEqual(calls.sign.typing_indicator, { type: "text" });

  const stored = await prisma.message.findUnique({ where: { id: message.id } });
  assert.equal(stored.text, null);
  assert.match(stored.media.description, /blue cotton/);
  await processInboundEvent(event);
  assert.equal(calls.looks.length, 1);
});

test("other AI services get the photo in their own format", async (t) => {
  const { receive } = await setup(t, { baseUrl: "https://api.openai.com/v1" });
  const { event } = await receive(photo());
  const calls = fakeNetwork(t);
  await processInboundEvent(event);
  assert.match(calls.looks[0].messages[1].content[1].image_url.url, /^data:image\/jpeg;base64,/);
  assert.match(calls.chat[0].messages.at(-1).content, /blue cotton shirt/);
});

test("a photo of medicine goes to a person without typing or an AI answer", async (t) => {
  for (const seen of ["MEDICAL: A strip of ten white pills.", "A doctor's note."]) {
    const { organizationId, receive, chat } = await setup(t);
    const { event } = await receive(photo());
    const calls = fakeNetwork(t, { seen });
    await processInboundEvent(event);
    assert.deepEqual(calls.log, ["send"]);
    assert.equal(calls.sent.text.body, MEDICAL_REPLY);
    assert.equal((await chat()).mode, "human");
    // Our own safety message does not make it look answered.
    assert.equal((await listWaiting({ organizationId })).chats[0].reason, "Medical question");
    t.mock.restoreAll();
  }
});

test("a medicine photo and a question right after it get one safety message", async (t) => {
  const { receive } = await setup(t);
  const [first, second] = [await receive(photo()), await receive({ text: "Do you sell this?" })];
  const calls = fakeNetwork(t, { seen: "MEDICAL: A box of capsules." });
  await Promise.all([processInboundEvent(first.event), processInboundEvent(second.event)]);
  assert.deepEqual(calls.log, ["send"]);
});

test("words under a photo count for the medical check", async (t) => {
  const { receive, chat } = await setup(t);
  const { event } = await receive(photo({ caption: "price of this tablet?" }));
  const calls = fakeNetwork(t);
  await processInboundEvent(event);
  assert.equal(calls.chat.length, 0);
  assert.equal((await chat()).mode, "human");
});

test("a file that cannot be opened still gets an answer", async (t) => {
  const cases = [
    { file: photo(), network: { seenStatus: 400 }, downloads: 1 },
    {
      file: { type: "document", media: { id: "media-1", mime_type: "application/zip", filename: "a.zip" } },
      network: {},
      downloads: 0,
    },
  ];
  for (const { file, network, downloads } of cases) {
    const { receive } = await setup(t);
    const { event } = await receive(file);
    const calls = fakeNetwork(t, network);
    assert.equal((await processInboundEvent(event)).ai.replied, true);
    assert.match(calls.chat[0].messages.at(-1).content, /could not open/);
    assert.equal(calls.downloads, downloads);
    t.mock.restoreAll();
  }
});

test("a photo and the question after it get one answer", async (t) => {
  const { receive } = await setup(t);
  const first = await receive(photo());
  const second = await receive({ text: "How much is this?" });
  const calls = fakeNetwork(t);
  const [bare, question] = await Promise.all([processInboundEvent(first.event), processInboundEvent(second.event)]);
  assert.equal(bare.ai.skipped, "newer-message");
  assert.equal(question.ai.replied, true);
  assert.equal(calls.looks.length, 1);
  assert.match(JSON.stringify(calls.chat[0].messages), /blue cotton shirt/);
  assert.equal(calls.log.filter((step) => step === "send").length, 1);
});

test("no look, tick or typing when the AI is not the one answering", async (t) => {
  for (const [options, prepare] of [
    [{ mode: "human" }],
    [{}, ({ organizationId }) => updateChannelSwitches({ organizationId, channel: "whatsapp", data: { ai: false } })],
  ]) {
    const chat = await setup(t, options);
    await prepare?.(chat);
    const { event } = await chat.receive(photo());
    const calls = fakeNetwork(t);
    await processInboundEvent(event);
    assert.deepEqual([calls.log, calls.looks.length, calls.downloads], [[], 0, 0]);
    t.mock.restoreAll();
  }
});

test("a practice number never contacts Meta", async (t) => {
  const { receive } = await setup(t, { providerMode: "simulator" });
  const { event } = await receive({ text: "Hi" });
  const calls = fakeNetwork(t);
  assert.equal((await processInboundEvent(event)).ai.replied, true);
  assert.deepEqual(calls.log, ["think"]);
});

test("a slow typing sign never lands after the answer", async (t) => {
  const { receive } = await setup(t);
  const { event } = await receive({ text: "Hi" });
  const calls = fakeNetwork(t, { signDelay: 150 });
  await processInboundEvent(event);
  assert.deepEqual(calls.log, ["think", "read+typing", "send"]);
});

test("Instagram shows seen and typing too", async (t) => {
  const { receive } = await setup(t, { channel: "instagram" });
  const { event } = await receive({ text: "Hi" });
  const calls = fakeNetwork(t);
  await processInboundEvent(event);
  assert.deepEqual(calls.log.filter((step) => step !== "think"), ["mark_seen", "typing_on", "send"]);
});

test("the AI steps aside in silence, and the team sees why until someone replies", async (t) => {
  const { organizationId, conversation, receive, chat } = await setup(t);
  const { event } = await receive({ text: "Can I talk to the owner?" });
  const calls = fakeNetwork(t, { chat: [useTool("handoff_to_human", { reason: "Wants the owner" })] });
  await processInboundEvent(event);
  assert.deepEqual([...calls.log].sort(), ["read+typing", "think"]);
  assert.deepEqual([(await chat()).mode, (await chat()).unreadCount], ["human", 1]);
  const { total, chats } = await listWaiting({ organizationId });
  assert.deepEqual([total, chats[0].name, chats[0].reason], [1, "Asha", "Wants the owner"]);

  const user = await prisma.user.create({
    data: { organizationId, email: `${organizationId}@example.com`, name: "Owner", passwordHash: "x" },
  });
  await replyToConversation({ organizationId, conversationId: conversation.id, userId: user.id, text: "Hello!" });
  assert.equal(calls.log.includes("read"), true);
  assert.equal((await listWaiting({ organizationId })).total, 0);

  // They write again, and wait again, though the AI had nothing to do with it.
  await receive({ text: "Are you there?" });
  assert.deepEqual((await listWaiting({ organizationId })).chats.map((item) => item.reason), [null]);
  await setConversationMode({ organizationId, conversationId: conversation.id, mode: "ai", userId: user.id });
  assert.equal((await listWaiting({ organizationId })).total, 0);
});

test("a reaction to our message is not something to answer", async (t) => {
  const { organizationId } = await setup(t);
  const phoneNumber = await prisma.whatsAppPhoneNumber.findFirst({ where: { organizationId } });
  const message = { id: "wamid.r", from: "15550777", type: "reaction", reaction: { message_id: "x", emoji: "👍" } };
  assert.equal(await processInboundMessage({ phoneNumber, message, contacts: [] }), null);
  assert.equal(await prisma.message.count({ where: { organizationId } }), 0);
});
