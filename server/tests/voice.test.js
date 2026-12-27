import test, { after } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "../src/lib/crypto.js";
import { prisma } from "../src/db/prisma.js";
import { updateCredentialSettings } from "../src/services/settings/index.js";
import { processInboundEvent } from "../src/services/workers/index.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";

const GOOGLE = "https://generativelanguage.googleapis.com/v1beta/openai";

after(async () => {
  await prisma.$disconnect();
});

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A business with an AI key and one unheard voice message. */
async function setup(t, { baseUrl = GOOGLE, channel = "whatsapp", link = null, mode = "ai" } = {}) {
  const suffix = Math.random().toString(36).slice(2, 10);
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Voice Org", slug: `voice-${suffix}`, plan: "unlimited" },
  });
  t.after(() => prisma.organization.delete({ where: { id: organizationId } }));
  await updateCredentialSettings({
    organizationId,
    data: { ai: { provider: "openai", apiKey: "ai-key", baseUrl, model: "test-model" } },
  });
  await prisma.aIAgent.create({ data: { organizationId, name: "Agent", systemPrompt: "Be kind.", model: "" } });

  let account = {};
  if (channel === "whatsapp") {
    const waba = await prisma.whatsAppAccount.create({
      data: { organizationId, name: "A", accessToken: encryptSecret("meta-token"), status: "ACTIVE" },
    });
    const number = await prisma.whatsAppPhoneNumber.create({
      data: {
        organizationId,
        whatsappAccountId: waba.id,
        phoneNumberId: `voice-${suffix}`,
        displayPhoneNumber: "+15550100",
        status: "CONNECTED",
      },
    });
    account = { phoneNumberId: number.id };
  } else {
    const instagram = await prisma.instagramAccount.create({
      data: { organizationId, igUserId: `voice-${suffix}`, username: "v", accessToken: encryptSecret("ig") },
    });
    account = { instagramAccountId: instagram.id };
  }
  const contact = await prisma.contact.create({
    data: { organizationId, waId: `1555${suffix}`, instagramId: `ig-${suffix}` },
  });
  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, channel, mode, lastMessagePreview: "[audio]", ...account },
  });
  const message = await prisma.message.create({
    data: {
      organizationId,
      contactId: contact.id,
      conversationId: conversation.id,
      channel,
      direction: "inbound",
      type: "audio",
      media: link ? { link } : { id: "media-1", type: "audio", voice: true },
      ...account,
    },
  });
  const event = {
    organizationId,
    conversationId: conversation.id,
    contactId: contact.id,
    messageId: message.id,
    type: "MESSAGE_RECEIVED",
    text: null,
  };
  return { organizationId, contact, conversation, message, event };
}

/** Stand in for Meta and the AI provider. `heard` is what the recording says. */
function fakeNetwork(t, { heard, status = 200 }) {
  const calls = { transcribe: [], chat: [], sent: [], other: [] };
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes(":generateContent")) {
      calls.transcribe.push({ url, body: JSON.parse(init.body), headers: init.headers });
      return status === 200
        ? json({ candidates: [{ content: { parts: [{ text: heard }] } }] })
        : json({ error: { message: "nope" } }, status);
    }
    if (url.endsWith("/audio/transcriptions")) {
      calls.transcribe.push({ url, form: init.body });
      return json({ text: heard });
    }
    if (url.endsWith("/chat/completions")) {
      calls.chat.push(JSON.parse(init.body));
      return json({ choices: [{ message: { content: "We are open until 5." } }] });
    }
    if (url.includes("/media-1")) return json({ url: "https://lookaside.fbsbx.com/voice", mime_type: "audio/ogg" });
    if (url.startsWith("https://lookaside.fbsbx.com/")) {
      return new Response(Buffer.from("OggS-voice"), { headers: { "content-type": "audio/ogg; codecs=opus" } });
    }
    if (url.includes("/messages")) {
      calls.sent.push(JSON.parse(init.body));
      return json({ messages: [{ id: `wamid.${Math.random()}` }], message_id: `mid.${Math.random()}` });
    }
    calls.other.push(url);
    return json({}, 404);
  };
  return calls;
}

test("a WhatsApp voice message is written down and answered", async (t) => {
  const { message, conversation, event } = await setup(t);
  const calls = fakeNetwork(t, { heard: "Are you open on Sunday?" });

  const result = await processInboundEvent(event);

  assert.equal(result.ai.replied, true);
  assert.equal(calls.transcribe.length, 1);
  assert.match(calls.transcribe[0].url, /models\/test-model:generateContent$/);
  const sentAudio = calls.transcribe[0].body.contents[0].parts[1].inlineData;
  assert.equal(sentAudio.mimeType, "audio/ogg");
  assert.equal(Buffer.from(sentAudio.data, "base64").toString(), "OggS-voice");
  assert.match(calls.chat[0].messages.at(-1).content, /^\[Voice message.*\] Are you open on Sunday\?$/);

  const stored = await prisma.message.findUnique({ where: { id: message.id } });
  assert.equal(stored.text, "Are you open on Sunday?");
  assert.equal(stored.media.transcribed, true);
  assert.equal(stored.media.id, "media-1");
  const chat = await prisma.conversation.findUnique({ where: { id: conversation.id } });
  assert.notEqual(chat.lastMessagePreview, "[audio]");

  // A retried job neither pays for the recording again nor answers twice.
  await processInboundEvent(event);
  assert.equal(calls.transcribe.length, 1);
  assert.equal(calls.sent.length, 1);
});

test("an OpenAI-style provider gets the file on its transcription route", async (t) => {
  const { event } = await setup(t, { baseUrl: "https://api.openai.com/v1" });
  const calls = fakeNetwork(t, { heard: "Hello there" });
  await processInboundEvent(event);
  assert.equal(calls.transcribe[0].url, "https://api.openai.com/v1/audio/transcriptions");
  assert.equal(calls.transcribe[0].form.get("model"), "gpt-transcribe");
  assert.equal(calls.transcribe[0].form.get("file").name, "voice.ogg");
});

test("a spoken medical question goes to a person", async (t) => {
  const { conversation, event } = await setup(t);
  const calls = fakeNetwork(t, { heard: "Which tablet should I take for fever?" });
  await processInboundEvent(event);
  assert.equal(calls.chat.length, 0);
  const after = await prisma.conversation.findUnique({ where: { id: conversation.id } });
  assert.equal(after.mode, "human");
});

test("saying only stop opts out without reaching the AI", async (t) => {
  const { contact, event } = await setup(t);
  const calls = fakeNetwork(t, { heard: "Stop." });
  const result = await processInboundEvent(event);
  assert.equal(result.ai.skipped, "consent-keyword");
  assert.equal(calls.chat.length, 0);
  assert.ok((await prisma.contact.findUnique({ where: { id: contact.id } })).optedOutAt);
});

test("an unclear or failed recording still gets an answer", async (t) => {
  for (const network of [{ heard: "NO_SPEECH" }, { heard: "", status: 400 }]) {
    const { message, event } = await setup(t);
    const calls = fakeNetwork(t, network);
    const result = await processInboundEvent(event);
    assert.equal(result.ai.replied, true);
    assert.match(calls.chat[0].messages.at(-1).content, /could not be heard/);
    assert.equal((await prisma.message.findUnique({ where: { id: message.id } })).text, null);
  }
});

test("a chat a person has taken over is not sent to the AI provider", async (t) => {
  const { event } = await setup(t, { mode: "human" });
  const calls = fakeNetwork(t, { heard: "Hello" });
  await processInboundEvent(event);
  assert.equal(calls.transcribe.length, 0);
});

test("Instagram recordings are fetched only from Meta's servers", async (t) => {
  const good = await setup(t, { channel: "instagram", link: "https://lookaside.fbsbx.com/ig?x=1" });
  const calls = fakeNetwork(t, { heard: "Price please" });
  await processInboundEvent(good.event);
  assert.equal((await prisma.message.findUnique({ where: { id: good.message.id } })).text, "Price please");

  for (const link of ["https://evil.example/a", "http://lookaside.fbsbx.com/a", "https://fbsbx.com.evil.example/a"]) {
    const bad = await setup(t, { channel: "instagram", link });
    const before = calls.transcribe.length;
    await processInboundEvent(bad.event);
    assert.equal(calls.transcribe.length, before);
    assert.ok(!calls.other.includes(link));
  }
});
