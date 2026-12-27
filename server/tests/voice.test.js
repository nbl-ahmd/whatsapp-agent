import test, { after } from "node:test";
import assert from "node:assert/strict";
import { encodeOggOpus } from "../src/lib/oggOpus.js";
import { readAloud, saidTheSame } from "../src/services/ai/live-speech.js";
import { speakable } from "../src/services/ai/voice-reply.js";
import { updateChannelSwitches } from "../src/services/channels/index.js";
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

/** Stand in for Google's Live connection. `script` answers the text it is given. */
function fakeLive(t, script) {
  const calls = [];
  const original = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  globalThis.WebSocket = class {
    constructor(url, options) {
      this.call = { url, headers: options?.headers, sent: [] };
      calls.push(this.call);
      setImmediate(() => this.onopen());
    }
    say(message) {
      const bytes = new TextEncoder().encode(JSON.stringify(message));
      setImmediate(() => this.onmessage({ data: bytes.buffer }));
    }
    send(raw) {
      const message = JSON.parse(raw);
      this.call.sent.push(message);
      if (message.setup) this.say({ setupComplete: {} });
      else script(this, message.clientContent.turns[0].parts[0].text);
    }
    close() {}
  };
  return calls;
}

/** Say `words` the way the Live service does, in several messages. */
const speaks = (words) => (socket, text) => {
  const said = words ?? text;
  const data = Buffer.alloc(24_000).toString("base64");
  socket.say({ serverContent: { modelTurn: { parts: [{ inlineData: { data } }] } } });
  socket.say({ serverContent: { outputTranscription: { text: said.slice(0, 5) } } });
  socket.say({ serverContent: { modelTurn: { parts: [{ inlineData: { data } }] }, outputTranscription: { text: said.slice(5) } } });
  socket.say({ serverContent: { turnComplete: true } });
};

/** Stand in for Meta and the AI provider. `heard` is what the recording says. */
function fakeNetwork(t, { heard, status = 200, reply = "We are open until 5.", speechStatus = 200, onSpeak, sendAudio }) {
  const calls = { speech: [], uploads: [], transcribe: [], chat: [], sent: [], other: [] };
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
      return json({ choices: [{ message: { content: reply } }] });
    }
    if (url.endsWith("/v1beta/interactions")) {
      calls.speech.push(JSON.parse(init.body));
      await onSpeak?.();
      const code = Array.isArray(speechStatus) ? (speechStatus[calls.speech.length - 1] ?? 200) : speechStatus;
      if (code !== 200) return json({ error: { message: "busy" } }, code);
      const data = Buffer.alloc(48_000).toString("base64");
      return json({ steps: [{ type: "model_output", content: [{ type: "audio", data }] }] });
    }
    if (/\/media$/.test(url)) {
      calls.uploads.push(init.body);
      return json({ id: "spoken-1" });
    }
    if (url.includes("/media-1")) return json({ url: "https://lookaside.fbsbx.com/voice", mime_type: "audio/ogg" });
    if (url.startsWith("https://lookaside.fbsbx.com/")) {
      return new Response(Buffer.from("OggS-voice"), { headers: { "content-type": "audio/ogg; codecs=opus" } });
    }
    if (url.includes("/messages")) {
      const payload = JSON.parse(init.body);
      calls.sent.push(payload);
      if (payload.type === "audio" && sendAudio) return sendAudio();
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

const speakReplies = ({ organizationId }) =>
  updateChannelSwitches({ organizationId, channel: "whatsapp", data: { voiceReplies: true } });

test("with voice replies on, a voice message gets a voice message back", async (t) => {
  const chat = await setup(t);
  await speakReplies(chat);
  const calls = fakeNetwork(t, { heard: "Are you open?" });
  await processInboundEvent(chat.event);

  const [request] = calls.speech;
  assert.equal(request.input[0].content[0].text, "We are open until 5.");
  assert.equal(request.store, false);
  assert.match(calls.chat[0].messages[0].content, /spoken aloud/);

  const file = calls.uploads[0].get("file");
  assert.equal(file.type, "audio/ogg; codecs=opus");
  assert.equal(Buffer.from(await file.arrayBuffer()).subarray(0, 4).toString(), "OggS");
  assert.equal(calls.sent.length, 1);
  assert.equal(calls.sent[0].type, "audio");
  assert.deepEqual(calls.sent[0].audio, { id: "spoken-1", voice: true });

  const stored = await prisma.message.findFirst({
    where: { conversationId: chat.conversation.id, direction: "outbound" },
  });
  assert.equal(stored.type, "audio");
  assert.equal(stored.text, "We are open until 5.");

  await processInboundEvent(chat.event);
  assert.equal(calls.speech.length, 1);
  assert.equal(calls.sent.length, 1);
});

test("replies stay written when speech is off, fails, or would not make sense", async (t) => {
  fakeLive(t, (socket) => socket.onclose({ code: 1011, reason: "busy" }));
  const cases = [
    { on: false, network: {}, speech: 0 },
    { on: true, network: { speechStatus: 429 }, speech: 2 },
    { on: true, network: { speechStatus: 503 }, speech: 4 },
    { on: true, network: { speechStatus: 403 }, speech: 1 },
    { on: true, network: { reply: "Book at https://example.com" }, speech: 0 },
    { on: true, network: {}, baseUrl: "https://api.openai.com/v1", speech: 0 },
  ];
  for (const { on, network, baseUrl, speech } of cases) {
    const chat = await setup(t, baseUrl ? { baseUrl } : {});
    if (on) await speakReplies(chat);
    const calls = fakeNetwork(t, { heard: "Hello", ...network });
    await processInboundEvent(chat.event);
    assert.equal(calls.speech.length, speech);
    assert.equal(calls.sent.length, 1);
    assert.equal(calls.sent[0].type, "text");
  }
});

test("a busy speech model is retried and the spare one used", async (t) => {
  const [lite, spare] = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"];
  for (const [speechStatus, models] of [
    [[503], [lite, spare]],
    [[503, 503], [lite, spare, lite]],
    [[429, 503], [lite, spare, spare]],
  ]) {
    fakeLive(t, (socket) => socket.onclose({ code: 1011, reason: "busy" }));
    const chat = await setup(t);
    await speakReplies(chat);
    const calls = fakeNetwork(t, { heard: "Hello", speechStatus });
    await processInboundEvent(chat.event);
    assert.deepEqual(calls.speech.map((request) => request.model), models);
    assert.deepEqual(calls.sent.map((sent) => sent.type), ["audio"]);
  }
});

test("a typed message gets a typed reply even with voice replies on", async (t) => {
  const chat = await setup(t);
  await speakReplies(chat);
  await prisma.message.update({ where: { id: chat.message.id }, data: { type: "text", text: "Hi", media: undefined } });
  const calls = fakeNetwork(t, { heard: "" });
  await processInboundEvent({ ...chat.event, text: "Hi" });
  assert.equal(calls.speech.length, 0);
  assert.equal(calls.sent[0].type, "text");
});

test("nothing is sent if a person takes over while the reply is being spoken", async (t) => {
  const chat = await setup(t);
  await speakReplies(chat);
  const calls = fakeNetwork(t, {
    heard: "Hello",
    onSpeak: () => prisma.conversation.update({ where: { id: chat.conversation.id }, data: { mode: "human" } }),
  });
  await processInboundEvent(chat.event);
  assert.equal(calls.speech.length, 1);
  assert.equal(calls.sent.length, 0);
});

test("a voice message WhatsApp refuses is sent once as text", async (t) => {
  const chat = await setup(t);
  await speakReplies(chat);
  const calls = fakeNetwork(t, {
    heard: "Hello",
    sendAudio: () => json({ error: { message: "Unsupported audio" } }, 400),
  });
  const result = await processInboundEvent(chat.event);
  assert.equal(result.ai.replied, true);
  assert.deepEqual(calls.sent.map((sent) => sent.type), ["audio", "text"]);
  const log = await prisma.auditLog.findFirst({
    where: { organizationId: chat.organizationId, action: "ai.reply" },
  });
  assert.equal(log.metadata.spoken, false);
  assert.equal(log.metadata.voiceProblem, "Unsupported audio");

  await processInboundEvent(chat.event);
  assert.equal(calls.sent.length, 2);
});

test("a voice message that may have arrived is not followed by text", async (t) => {
  const chat = await setup(t);
  await speakReplies(chat);
  const calls = fakeNetwork(t, {
    heard: "Hello",
    sendAudio: () => {
      throw new Error("timed out");
    },
  });
  await processInboundEvent(chat.event).catch(() => {});
  await processInboundEvent(chat.event).catch(() => {});
  assert.deepEqual(calls.sent.map((sent) => sent.type), ["audio"]);
});

test("only words worth hearing are spoken", () => {
  assert.equal(speakable("*Yes!* We open at 9 \u{1F60A}"), "Yes! We open at 9");
  assert.equal(speakable("- Cut 300\n- Colour 900"), null);
  assert.equal(speakable("Write to hello@example.com"), null);
  assert.equal(speakable("a".repeat(401)), null);
  assert.equal(speakable("\u{1F60A}"), null);
});

test("the voice file is well-formed Ogg Opus with the right length", async () => {
  const file = await encodeOggOpus(Buffer.alloc(24_000 * 2 * 3 + 274));
  const pages = [];
  for (let at = 0; at < file.length; ) {
    assert.equal(file.toString("latin1", at, at + 4), "OggS");
    const count = file[at + 26];
    const body = file.subarray(at + 27, at + 27 + count).reduce((sum, size) => sum + size, 0);
    pages.push({ flags: file[at + 5], granule: Number(file.readBigUInt64LE(at + 6)), sequence: file.readUInt32LE(at + 18) });
    at += 27 + count + body;
  }
  assert.deepEqual(pages.map((page) => page.sequence), pages.map((_, index) => index));
  assert.equal(pages[0].flags, 2);
  assert.equal(pages.at(-1).flags, 4);
  assert.equal(pages.at(-1).granule, (24_000 * 3 + 137) * 2 + 312);
});

test("the Live model reads the reply when both speech models are busy", async (t) => {
  const chat = await setup(t);
  await speakReplies(chat);
  const live = fakeLive(t, speaks());
  const calls = fakeNetwork(t, { heard: "Hello", speechStatus: 503 });
  await processInboundEvent(chat.event);
  assert.equal(calls.speech.length, 2);
  assert.deepEqual(calls.sent.map((sent) => sent.type), ["audio"]);

  assert.equal(live.length, 1);
  assert.equal(live[0].headers["x-goog-api-key"], "ai-key");
  assert.ok(!live[0].url.includes("ai-key"));
  const { setup: opening } = live[0].sent[0];
  assert.equal(opening.model, "models/gemini-4-live");
  assert.equal(opening.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.equal(live[0].sent[1].clientContent.turns[0].parts[0].text, "We are open until 5.");
});

test("a backup voice that changes the words is never sent", async (t) => {
  const chat = await setup(t);
  await speakReplies(chat);
  fakeLive(t, speaks("We are open until 6."));
  const calls = fakeNetwork(t, { heard: "Hello", speechStatus: 503 });
  await processInboundEvent(chat.event);
  assert.deepEqual(calls.sent.map((sent) => sent.type), ["text"]);
});

test("the backup voice does not wait for playback, and gives up on silence", async (t) => {
  const read = (timeoutMs) =>
    readAloud({ text: "നമസ്കാരം", apiKey: "k", model: "gemini-4-live", voice: "Kore", timeoutMs });
  const live = fakeLive(t, (socket, text) => {
    const data = Buffer.alloc(480).toString("base64");
    socket.say({ serverContent: { modelTurn: { parts: [{ inlineData: { data } }] } } });
    socket.say({ serverContent: { generationComplete: true } });
    socket.say({ serverContent: { outputTranscription: { text } } });
  });
  assert.equal((await read(5_000)).length, 480);
  assert.equal(live[0].sent[0].setup.generationConfig.speechConfig.languageCode, "ml");

  // Seen for real: the turn ends before its transcript arrives, or without one.
  const ends = (words) => (socket) => {
    const data = Buffer.alloc(480).toString("base64");
    socket.say({ serverContent: { modelTurn: { parts: [{ inlineData: { data } }] }, turnComplete: true } });
    if (words) socket.say({ serverContent: { outputTranscription: { text: words } } });
  };
  fakeLive(t, ends("നമസ്കാരം"));
  assert.equal((await read(5_000)).length, 480);
  fakeLive(t, ends(null));
  await assert.rejects(read(5_000), /did not report/);

  fakeLive(t, () => {});
  await assert.rejects(read(50), /too long/);
});

test("the backup voice may be spelled differently, but must say the same words", () => {
  assert.ok(saidTheSame("We're open, until 5 p.m.", "we're open until 5 PM"));
  assert.ok(saidTheSame("ഇങ്ങള് നാളെ രാവിലെ വന്നോളീ", "ഇങ്ങൾ നാളെ രാവിലെ വന്നോളീ."));
  for (const [text, heard] of [
    ["We are not open on Sunday", "We are open on Sunday"],
    ["A haircut costs three hundred rupees", "A haircut costs eight hundred rupees"],
    ["A haircut is 300 rupees", "A haircut is 800 rupees"],
    ["ഹെയർകട്ടിന് മുന്നൂറ് രൂപയാണ് ഇപ്പോ", "ഹെയർകട്ടിന് എണ്ണൂറ് രൂപയാണ് ഇപ്പോ"],
    ["ഞായറാഴ്ച ഞമ്മള് രാവിലെ തുറക്കും", "ഞായറാഴ്ച ഞമ്മള് രാവിലെ തുറക്കില്ല"],
    ["വൈകിട്ട് അഞ്ച് വരെ ഇണ്ടാവും", "വൈകിട്ട് അഞ്ചര വരെ ഇണ്ടാവും"],
    ["Hello", ""],
  ]) {
    assert.ok(!saidTheSame(text, heard), `${text} / ${heard}`);
  }
});

test("the backup keeps the Kozhikode voice for Malayalam", async (t) => {
  const chat = await setup(t);
  await speakReplies(chat);
  const live = fakeLive(t, speaks());
  const calls = fakeNetwork(t, { heard: "Hello", reply: "നാളെ വന്നോളീ", speechStatus: 503 });
  await processInboundEvent(chat.event);
  const { speechConfig } = live[0].sent[0].setup.generationConfig;
  assert.equal(speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "ml-in-podcaster-1");
  assert.equal(speechConfig.languageCode, "ml");
  assert.equal(calls.sent[0].type, "audio");
});

test("Malayalam is written the way people in Kozhikode speak, and read by the fuller model", async (t) => {
  const chat = await setup(t);
  await speakReplies(chat);
  const reply = "ഇങ്ങള് നാളെ വന്നോളീ";
  const calls = fakeNetwork(t, { heard: "നാളെ തുറക്കുമോ?", reply });
  await processInboundEvent(chat.event);
  assert.match(calls.chat[0].messages[0].content, /Kozhikode/);
  assert.equal(calls.speech[0].model, "gemini-3.8-flash-tts");
  assert.equal(calls.speech[0].generation_config.speech_config[0].voice, "ml-in-podcaster-1");
  assert.equal(calls.speech[0].input[0].content[0].text, reply);
  assert.equal(calls.sent[0].type, "audio");
});
