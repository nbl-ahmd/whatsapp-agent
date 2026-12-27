import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createMediaServer } from "../src/server.js";
import { Caller, fakeGemini, until } from "./helpers.js";

/**
 * A whole call on this machine: signed webhook -> API -> media service -> WebRTC
 * -> speech model and back. Only Meta and Google are stand-ins. Each voice is a
 * different pitch, so silence or an echo cannot pass for a conversation.
 */

const skip = process.env.DATABASE_URL ? false : "needs DATABASE_URL, a local database";
const SECRET = "e2e-".padEnd(40, "x");
const APP_SECRET = "app-secret";
const CALLER = 440;
const GREETING = 880;
const ANSWER = 1_200;
const FORBIDDEN = 1_600;
const FIXED_LINE = 660;
const closers = [];
let disconnect = () => {};
const listen = async (server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  closers.push(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
};
after(async () => {
  for (const close of closers) close();
  await disconnect();
});

async function world(t, script) {
  const actions = [];
  const caller = new Caller({ pitches: [GREETING, ANSWER, FORBIDDEN, FIXED_LINE], speaks: CALLER });
  t.after(() => caller.close());

  const graph = await listen(
    createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      actions.push(body.action ?? "message");
      if (body.action === "pre_accept") await caller.accept(body.session.sdp);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, messages: [{ id: `wamid.${Math.random()}` }] }));
    }),
  );
  const gemini = await fakeGemini(script);
  t.after(() => gemini.close());

  Object.assign(process.env, {
    ENCRYPTION_KEY: process.env.ENCRYPTION_KEY || "test-encryption-key",
    WHATSAPP_APP_SECRET: APP_SECRET,
  });
  const from = (path) => import(`../../server/src/${path}`);
  const [{ createApp }, { env }, { prisma }, { encryptSecret }] = await Promise.all([
    from("app.js"),
    from("config/env.js"),
    from("db/prisma.js"),
    from("lib/crypto.js"),
  ]);
  disconnect = () => prisma.$disconnect();
  const api = await listen(createServer(createApp()));
  const media = createMediaServer({ secret: SECRET, apiUrl: api, gemini: { url: gemini.url, apiKey: "k", model: "m" } });
  Object.assign(env.calls, { mediaUrl: await listen(media), mediaSecret: SECRET });
  t.after(() => media.endAllCalls());
  env.meta.graphApiBaseUrl = graph;

  const tag = Math.random().toString(36).slice(2, 10);
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Heron Test", slug: `e2e-${tag}`, plan: "unlimited", settings: { channels: { whatsapp: { calls: true } } } },
  });
  t.after(() => prisma.organization.delete({ where: { id: organizationId } }));
  await prisma.aIAgent.create({ data: { organizationId, name: "Agent", isActive: true, systemPrompt: "You help guests of {{organization}}." } });
  await prisma.knowledgeDoc.create({ data: { organizationId, title: "Parking", body: "Parking is free behind the lake house." } });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "a", status: "ACTIVE", accessToken: encryptSecret("t"), appSecret: encryptSecret(APP_SECRET) },
  });
  const phoneNumberId = `e2e-${tag}`;
  await prisma.whatsAppPhoneNumber.create({
    data: { organizationId, whatsappAccountId: account.id, phoneNumberId, displayPhoneNumber: "+15550177", status: "CONNECTED" },
  });

  const callId = `wacid.${tag}`;
  async function webhook(call) {
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "WABA",
          changes: [
            {
              field: "calls",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: phoneNumberId },
                contacts: [{ wa_id: "15550188", profile: { name: "Asha" } }],
                calls: [{ id: callId, from: "15550188", to: "15550177", direction: "USER_INITIATED", timestamp: String(Math.floor(Date.now() / 1000)), ...call }],
              },
            },
          ],
        },
      ],
    });
    const response = await fetch(`${api}/api/webhooks/whatsapp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": `sha256=${createHmac("sha256", APP_SECRET).update(body).digest("hex")}`,
      },
      body,
    });
    assert.equal(response.status, 200, await response.text());
  }
  const started = Date.now();
  await webhook({ event: "connect", session: { sdp_type: "offer", sdp: await caller.offer() } });
  const webhookMs = Date.now() - started;
  const record = () => prisma.message.findUnique({ where: { externalMessageId: callId } });
  return { actions, caller, gemini, prisma, record, webhook, webhookMs };
}

test("a customer's call is answered, both sides hear each other, and a tool runs", { skip, timeout: 20_000 }, async (t) => {
  const { actions, caller, gemini, record, webhook, webhookMs } = await world(t, async (session) => {
    await until(() => session.texts.length, "the greeting request");
    session.say(GREETING, 1, "Hello, this is the AI assistant of Heron Test.");
    session.done();
    await until(() => session.ear.heard.has(CALLER), "the caller's voice");
    session.hear("Where can I ");
    session.hear("park?");
    session.send({ toolCall: { functionCalls: [{ id: "t1", name: "search_knowledge", args: { query: "parking" } }] } });
    await until(() => session.toolResults.length, "the tool result");
    session.say(ANSWER, 1, "Parking is free behind the lake house.");
    session.done();
  });

  await until(() => caller.ear.heard.has(ANSWER), "the answer in the caller's ear", 15_000);
  assert.ok(caller.ear.heard.has(GREETING));
  const [session] = gemini.sessions;
  assert.ok(session.ear.heard.has(CALLER));
  assert.match(session.setup.systemInstruction.parts[0].text, /guests of Heron Test/);
  assert.match(JSON.stringify(session.toolResults[0]), /behind the lake house/);
  assert.deepEqual(actions, ["pre_accept", "accept"]);
  assert.ok(webhookMs < 2_000, `the webhook took ${webhookMs} ms`);

  await webhook({ event: "terminate", status: "COMPLETED", duration: 63 });
  await until(() => session.closed, "the speech session to close");
  const message = await until(async () => {
    const row = await record();
    return row.context.call.lines.length >= 3 && row.context.call.state === "ended" && row;
  }, "the record");
  assert.equal(message.text, "Voice call, 1 min 3 s");
  assert.deepEqual(message.context.call.lines.map(({ who, text }) => `${who}: ${text}`), [
    "ai: Hello, this is the AI assistant of Heron Test.",
    "customer: Where can I park?",
    "ai: Parking is free behind the lake house.",
  ]);
});

test("a medical question is never answered by the model, even if it speaks first", { skip, timeout: 20_000 }, async (t) => {
  const { actions, caller, gemini, prisma, record } = await world(t, async (session, count) => {
    await until(() => session.texts.length, "something to say");
    if (count === 2) {
      session.say(FIXED_LINE, 1, session.texts[0]);
      session.done();
      return;
    }
    session.say(GREETING, 0.6, "Hello.");
    session.done();
    await until(() => session.ear.heard.has(CALLER), "the caller's voice");
    // The answer arrives before the question has been written down.
    session.say(FORBIDDEN, 2, "Give him half a tablet.");
    await new Promise((resolve) => setTimeout(resolve, 300));
    session.hear("How much paracet");
    session.hear("amol can my son take?");
  });

  await until(() => actions.includes("terminate"), "the hang-up", 20_000);
  assert.ok(caller.ear.heard.has(FIXED_LINE));
  // The first piece alone looks harmless, so a moment may slip out, but never a sentence.
  assert.ok(!caller.ear.heard.has(FORBIDDEN));
  assert.match(gemini.sessions[1].texts[0], /can't answer medical questions/);
  assert.ok(!JSON.stringify(gemini.sessions[1].setup).includes("paracet"));
  assert.ok(actions.includes("message"), "the fixed reply was also sent in writing");
  const { conversationId } = await record();
  assert.equal((await prisma.conversation.findUnique({ where: { id: conversationId } })).mode, "human");
});
