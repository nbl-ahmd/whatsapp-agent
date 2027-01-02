import test, { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { contentOf } from "../src/services/ai/agent.js";
import { changeCredits } from "../src/services/billing/credits.js";
import { updateChannelSwitches } from "../src/services/channels/index.js";
import { showRead } from "../src/services/messages/outbound.js";
import { replyToConversation } from "../src/services/messages/reply.js";
import { pushAboutChat, transport } from "../src/services/push/index.js";
import { bootstrapOrganizationDefaults } from "../src/services/organizations/service.js";
import { deriveEventType, extractCallChanges, normalizeCall } from "../src/services/webhooks/normalize.js";
import { handleWhatsAppWebhook, hashWebhookPayload } from "../src/services/webhooks/process.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";
const SECRET = "a".repeat(40);
const rand = () => Math.random().toString(36).slice(2, 10);

/** Stands in for both the media service and Meta, and writes down who asked for what. */
const seen = [];
let failOn = null;
const fake = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
  const path = decodeURIComponent(req.url);
  const step = path.startsWith("/graph") ? `meta:${body.action}` : `media:${req.method} ${path.replace(/wacid\.\w+/, "ID")}`;
  seen.push({ step, body, path });
  const failing = step === failOn;
  const answers = { "media:POST /calls": { sdp: "OUR-ANSWER" }, "media:POST /calls/ID/connected": { connected: true } };
  res.writeHead(failing ? 500 : 200, { "content-type": "application/json" });
  res.end(JSON.stringify(failing ? { error: { message: "no" } } : (answers[step] ?? { success: true })));
});
fake.listen(0, "127.0.0.1");
await once(fake, "listening");
const api = createApp().listen(0, "127.0.0.1");
await once(api, "listening");
// Nothing in this file may leave the machine.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (new URL(input).hostname !== "127.0.0.1") throw new Error(`A test tried to reach ${new URL(input).hostname}`);
  return realFetch(input, init);
};
const address = (server) => `http://127.0.0.1:${server.address().port}`;

beforeEach(() => {
  seen.length = 0;
  failOn = null;
  env.calls.mediaUrl = address(fake);
  env.calls.mediaSecret = SECRET;
  env.meta.graphApiBaseUrl = `${address(fake)}/graph`;
});
afterEach(() => {
  env.meta.blockedNumbers = "";
});
after(async () => {
  fake.close();
  api.close();
  await prisma.$disconnect();
});

const steps = () => seen.map((entry) => entry.step);
async function until(check, what) {
  for (let i = 0; i < 100; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out waiting for ${what}; saw ${steps().join(", ")}`);
}

async function business(t, { calls = true, providerMode = "meta" } = {}) {
  const organization = await prisma.organization.create({
    data: { name: "Calls Org", slug: `calls-${rand()}`, plan: "unlimited", settings: { callsAllowed: true } },
  });
  const organizationId = organization.id;
  t.after(() => prisma.organization.delete({ where: { id: organizationId } }));
  await bootstrapOrganizationDefaults({ organizationId });
  await prisma.aIAgent.updateMany({ where: { organizationId }, data: { isActive: true } });
  if (calls) await updateChannelSwitches({ organizationId, channel: "whatsapp", data: { calls: true } });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "acct", status: "ACTIVE", accessToken: encryptSecret("test-token") },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `calls-${rand()}`,
      displayPhoneNumber: "+15550100",
      status: "CONNECTED",
      providerMode,
    },
  });
  return { organizationId, number };
}

const seconds = (ago = 0) => String(Math.floor(Date.now() / 1000) - ago);
function webhook(number, call) {
  const payload = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA",
        changes: [
          {
            field: "calls",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550100", phone_number_id: number.phoneNumberId },
              contacts: [{ profile: { name: "Asha" }, wa_id: "15550111" }],
              calls: [{ from: "15550111", to: "15550100", direction: "USER_INITIATED", timestamp: seconds(), ...call }],
            },
          },
        ],
      },
    ],
  };
  return { payload, rawBody: JSON.stringify({ ...payload, nonce: rand() }) };
}
const connect = (id, extra = {}) => ({ id, event: "connect", session: { sdp_type: "offer", sdp: "META-OFFER" }, ...extra });
const terminate = (id, extra = {}) => ({ id, event: "terminate", status: "COMPLETED", ...extra });
const deliver = (number, call) => handleWhatsAppWebhook(webhook(number, call));
const row = (id) => prisma.message.findUnique({ where: { externalMessageId: id } });
const stateOf = async (id) => (await row(id))?.context.call.state;

async function event(body, secret = SECRET) {
  const response = await fetch(`${address(api)}/api/calls/events`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()).data };
}

async function liveCall(t, options) {
  const { organizationId, number } = await business(t, options);
  const id = `wacid.${rand()}`;
  await deliver(number, connect(id));
  await until(() => steps().includes("media:POST /calls/ID/start"), "the call to start");
  return { organizationId, number, id, conversationId: (await row(id)).conversationId };
}

test("calls are read from their own webhook field, without the SDP in the record", () => {
  const { payload } = webhook({ phoneNumberId: "1" }, connect("wacid.a"));
  const [change] = extractCallChanges(payload);
  assert.equal(change.phoneNumberId, "1");
  assert.equal(deriveEventType(payload), "CALL_RECEIVED");
  const call = normalizeCall({ organizationId: "o", phoneNumberId: "1", call: change.value.calls[0], contacts: change.value.contacts });
  assert.deepEqual(
    [call.event, call.waId, call.profileName, call.offer, call.fromCustomer],
    ["started", "15550111", "Asha", "META-OFFER", true],
  );
  assert.equal(call.raw.session, undefined);

  // Meta documents both a single status and a list.
  for (const status of ["FAILED", ["Failed", "Completed"]]) {
    assert.equal(normalizeCall({ call: terminate("x", { status, duration: 65 }) }).failed, true);
  }
  assert.equal(deriveEventType(webhook({ phoneNumberId: "1" }, terminate("x")).payload), "CALL_ENDED");
});

test("a call is connected, then accepted with the same SDP, and only then has sound", async (t) => {
  const { number, id } = await liveCall(t);
  assert.deepEqual(steps(), [
    "media:POST /calls",
    "meta:pre_accept",
    "media:POST /calls/ID/connected",
    "meta:accept",
    "media:POST /calls/ID/start",
  ]);
  const [open, preAccept, , accept] = seen;
  assert.equal(open.body.sdp, "META-OFFER");
  assert.match(open.body.brief.instructions, /never give medical advice/i);
  assert.match(open.body.brief.instructions, /phone call/);
  // In a chat the AI steps aside in silence; on the phone it has to say goodbye.
  const handOff = open.body.brief.tools.find((tool) => tool.name === "handoff_to_human").description;
  assert.doesNotMatch(open.body.brief.instructions + handOff, /write nothing|told nothing|Never tell the customer/i);
  const tools = open.body.brief.tools.map((tool) => tool.name);
  assert.ok(tools.includes("handoff_to_human") && tools.includes("search_knowledge") && tools.includes("end_call"));
  assert.ok(!tools.includes("offer_choices") && !tools.includes("send_whatsapp_message"));
  assert.ok(preAccept.path.endsWith(`/${number.phoneNumberId}/calls`));
  assert.deepEqual(preAccept.body, {
    messaging_product: "whatsapp",
    call_id: id,
    action: "pre_accept",
    session: { sdp_type: "answer", sdp: "OUR-ANSWER" },
  });
  assert.deepEqual(accept.body.session, preAccept.body.session);
  // Nothing that identifies the business goes to the media service.
  assert.ok(!JSON.stringify(open.body).includes(number.organizationId));
  // The text AI must not answer a call as if it were a message.
  assert.equal(await prisma.job.count({ where: { organizationId: number.organizationId } }), 0);
});

test("a caller who hides their number is answered, and is nobody else", async (t) => {
  const { number, organizationId } = await business(t);
  const ids = [`wacid.${rand()}`, `wacid.${rand()}`];
  const users = [`IN.${rand()}`, `IN.${rand()}`];
  for (const [index, id] of ids.entries()) {
    await deliver(number, connect(id, { from: undefined, from_user_id: users[index] }));
    await until(async () => (await stateOf(id)) === "live", "the call to be answered");
  }
  const contacts = await prisma.contact.findMany({ where: { organizationId }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(contacts.map((contact) => [contact.whatsappUserId, contact.waId]), users.map((user) => [user, null]));

  const nobody = `wacid.${rand()}`;
  const result = await deliver(number, connect(nobody, { from: undefined }));
  assert.deepEqual([result.processed, result.errors, await row(nobody)], [0, [], null]);
  assert.equal(await prisma.contact.count({ where: { organizationId } }), 2);
});

test("a repeated webhook does not answer twice, and Meta's ending is recorded once", async (t) => {
  const { number, id } = await liveCall(t);
  await deliver(number, connect(id));
  assert.equal(steps().filter((step) => step === "media:POST /calls").length, 1);

  await deliver(number, terminate(id, { duration: 125 }));
  await until(() => steps().includes("media:DELETE /calls/ID"), "the media service to be told");
  assert.equal((await row(id)).text, "Voice call, 2 min 5 s");
  const { processed } = await deliver(number, terminate(id, { duration: 125 }));
  assert.equal(processed, 0);
  // Meta already knows, so it is not told to hang up again.
  await event({ callId: id, type: "ended", reason: "hung-up" });
  assert.ok(!steps().includes("meta:terminate"));
});

test("a call the AI may not take is refused and shown as missed", async (t) => {
  const { organizationId, number } = await business(t);
  const first = `wacid.${rand()}`;
  await deliver(number, connect(first));
  await until(async () => (await stateOf(first)) === "live", "the first call");
  await deliver(number, terminate(first));
  await prisma.conversation.updateMany({ where: { organizationId }, data: { mode: "human" } });
  seen.length = 0;

  const id = `wacid.${rand()}`;
  await deliver(number, connect(id));
  await until(() => steps().includes("meta:reject"), "the refusal");
  assert.ok(!steps().includes("media:POST /calls"));
  const message = await row(id);
  assert.equal(message.text, "Missed voice call");
  assert.equal((await prisma.conversation.findUnique({ where: { id: message.conversationId } })).lastMessagePreview, "Missed voice call");
});

test("calls are left alone until switched on, when set up late, or on a practice number", async (t) => {
  const off = await business(t, { calls: false });
  const offId = `wacid.${rand()}`;
  await deliver(off.number, connect(offId));
  await until(async () => (await stateOf(offId)) === "missed", "the missed call");

  const on = await business(t);
  const lateId = `wacid.${rand()}`;
  await deliver(on.number, connect(lateId, { timestamp: seconds(120) }));
  await until(async () => (await stateOf(lateId)) === "missed", "the late call");
  assert.deepEqual(steps(), []);

  await liveCall(t, { providerMode: "simulator" });
  assert.ok(!steps().some((step) => step.startsWith("meta:")));
});

test("a blocked number's calls are neither stored nor answered", async (t) => {
  const { number } = await business(t);
  env.meta.blockedNumbers = "+1 555 0100";
  const id = `wacid.${rand()}`;
  const delivery = webhook(number, connect(id));
  assert.deepEqual(await handleWhatsAppWebhook(delivery), { duplicate: false, processed: 0, errors: [] });
  assert.equal(await row(id), null);
  assert.equal(await prisma.webhookEvent.count({ where: { externalEventId: hashWebhookPayload(delivery.rawBody) } }), 0);
  assert.deepEqual(steps(), []);
});

test("odd call webhooks are ignored without an error Meta would retry", async (t) => {
  const { number } = await business(t);
  const odd = [
    terminate(`wacid.${rand()}`), // never saw it start
    connect(`wacid.${rand()}`, { from: undefined }), // hidden number
    connect(`wacid.${rand()}`, { direction: "BUSINESS_INITIATED" }),
    connect(undefined),
    { id: `wacid.${rand()}`, event: "ringing" },
  ];
  for (const call of odd) assert.deepEqual((await deliver(number, call)).errors, []);
  assert.deepEqual(steps(), []);
});

test("if Meta refuses the accept, both sides are closed and the call is missed", async (t) => {
  const { number } = await business(t);
  failOn = "meta:accept";
  const id = `wacid.${rand()}`;
  await deliver(number, connect(id));
  await until(() => steps().includes("meta:terminate") && steps().includes("media:DELETE /calls/ID"), "the clean-up");
  // Saved alongside the clean-up, not before it.
  await until(async () => (await stateOf(id)) === "missed", "the missed call");
  assert.ok(!steps().includes("media:POST /calls/ID/start"));
});

test("only the media service may report on a call", async (t) => {
  const { id } = await liveCall(t);
  assert.equal((await event({ callId: id, type: "lines", lines: [] }, "wrong")).status, 401);
  assert.equal((await event({ callId: "wacid.unknown", type: "lines" })).status, 404);
  assert.equal((await event({ callId: id, type: "nonsense" })).status, 400);
  env.calls.mediaSecret = "";
  assert.equal((await event({ callId: id, type: "lines", lines: [] }, "")).status, 401);
});

test("tools run for the call's own customer, and only those the agent has", async (t) => {
  const { id, conversationId } = await liveCall(t);
  await prisma.knowledgeDoc.create({
    data: { organizationId: (await row(id)).organizationId, title: "Parking", body: "Parking is free behind the lake house." },
  });
  const found = await event({ callId: id, type: "tool", name: "search_knowledge", args: { query: "parking" } });
  assert.match(found.data.result.found, /behind the lake house/);

  const refused = await event({ callId: id, type: "tool", name: "send_whatsapp_message", args: { text: "x" } });
  assert.match(refused.data.error, /not available/);
  assert.deepEqual((await event({ callId: id, type: "tool", name: "end_call", args: {} })).data, { result: { ok: true }, endCall: true });

  const handed = await event({ callId: id, type: "tool", name: "handoff_to_human", args: { reason: "asked" } });
  assert.equal(handed.data.endCall, true);
  assert.equal((await prisma.conversation.findUnique({ where: { id: conversationId } })).mode, "human");
  // It handed over itself, so it may finish saying goodbye.
  assert.equal((await event({ callId: id, type: "lines", lines: [{ who: "ai", text: "Goodbye" }] })).data.stop, false);
});

test("what was said is kept in the chat for the team and for the AI's memory", async (t) => {
  const { id } = await liveCall(t);
  await event({ callId: id, type: "lines", lines: [{ who: "caller", text: "Is Friday free?" }, { who: "ai", text: "Yes, it is." }] });
  await event({ callId: id, type: "ended", reason: "completed" });
  assert.ok(steps().includes("meta:terminate"));
  const message = await row(id);
  assert.match(message.text, /^Voice call, \d+ s$/);
  assert.equal(contentOf(message), `[${message.text}]\nCustomer: Is Friday free?\nYou: Yes, it is.`);
});

test("a medical question on a call goes to a person, with the fixed reply in writing", async (t) => {
  const { id, conversationId } = await liveCall(t, { providerMode: "simulator" });
  assert.equal((await event({ callId: id, type: "medical" })).data.handedOff, true);
  assert.equal((await prisma.conversation.findUnique({ where: { id: conversationId } })).mode, "human");
  const reply = await prisma.message.findFirst({ where: { conversationId, direction: "outbound" } });
  assert.match(reply.text, /can't advise on health questions/);
});

test("a teammate replying in the inbox takes the AI off the phone", async (t) => {
  const { organizationId, id, conversationId } = await liveCall(t, { providerMode: "simulator" });
  await replyToConversation({ organizationId, conversationId, userId: null, text: "I'll take this one" });
  await until(() => steps().includes("media:DELETE /calls/ID"), "the call to be ended");
  assert.equal((await event({ callId: id, type: "lines", lines: [] })).data.stop, true);
});

test("a call cut off by a fault leaves the chat with a person", async (t) => {
  const { id, conversationId } = await liveCall(t);
  await event({ callId: id, type: "ended", reason: "speech-model-lost" });
  assert.equal((await prisma.conversation.findUnique({ where: { id: conversationId } })).mode, "human");
});

const chatOf = (organizationId) => prisma.conversation.findFirstOrThrow({ where: { organizationId } });

test("the admin's switches and a paused account stop calls, without alerting the team", async (t) => {
  for (const billing of [{ disabled: ["ai"] }, { disabled: ["voice"] }, { pausedAt: new Date() }]) {
    const { organizationId, number } = await business(t);
    await prisma.organizationBilling.create({ data: { organizationId, ...billing } });
    seen.length = 0;
    const id = `wacid.${rand()}`;
    await deliver(number, connect(id));
    await until(() => steps().includes("meta:reject"), "the refusal");
    assert.equal((await row(id)).context.call.reason, "switched-off-by-operator");
    assert.ok(!steps().includes("media:POST /calls"));
    assert.equal((await chatOf(organizationId)).mode, "ai");
  }
});

test("on our key credits decide who is answered, not the message limit", async (t) => {
  const before = { ...env.ai };
  t.after(() => Object.assign(env.ai, before));
  Object.assign(env.ai, { provider: "openai", apiKey: "test-key", model: "test-model" });
  const { organizationId, number } = await business(t);
  await prisma.organization.update({ where: { id: organizationId }, data: { accountType: "ai_included" } });
  await prisma.organizationBilling.create({ data: { organizationId, limits: { aiCredits: 0, monthlyMessages: 0 } } });
  const refused = `wacid.${rand()}`;
  await deliver(number, connect(refused));
  await until(() => steps().includes("meta:reject"), "the refusal");
  const chat = await chatOf(organizationId);
  assert.equal(chat.mode, "human");
  assert.match(chat.variables.handoff.reason, /credits are used up/);

  await changeCredits({ organizationId, amount: 5, kind: "topup" });
  await prisma.conversation.update({ where: { id: chat.id }, data: { mode: "ai" } });
  await deliver(number, connect(`wacid.${rand()}`));
  await until(() => steps().includes("media:POST /calls/ID/start"), "the answered call");
});

test("on their own key the plan's message limit still counts, and the team is told", async (t) => {
  const { organizationId, number } = await business(t);
  await prisma.organizationBilling.create({ data: { organizationId, limits: { monthlyMessages: 0 } } });
  await deliver(number, connect(`wacid.${rand()}`));
  await until(() => steps().includes("meta:reject"), "the refusal");
  assert.match((await chatOf(organizationId)).variables.handoff.reason, /message limit/);
});

test("a call to a chat a person has is announced as a missed call", async (t) => {
  const { organizationId, number, id } = await liveCall(t);
  await deliver(number, terminate(id));
  const chat = await chatOf(organizationId);
  await prisma.conversation.update({ where: { id: chat.id }, data: { mode: "human" } });
  const user = await prisma.user.create({ data: { organizationId, email: `${rand()}@example.test`, passwordHash: "x" } });
  await prisma.pushDevice.create({ data: { userId: user.id, endpoint: `https://fcm.googleapis.com/${rand()}`, p256dh: "x", auth: "x" } });
  const got = [];
  t.mock.method(transport, "send", async (_to, body) => got.push(JSON.parse(body)));

  await deliver(number, connect(`wacid.${rand()}`));
  const job = await until(() => prisma.job.findFirst({ where: { organizationId, topic: "push.send" } }), "the alert");
  await pushAboutChat(job.payload);
  assert.deepEqual(got.map(({ title, body }) => [title, body]), [["Asha", "Called, and nobody answered"]]);
});

test("a fault while answering puts a person on the chat, but not when the caller just hung up", async (t) => {
  const broken = await business(t);
  failOn = "meta:pre_accept";
  await deliver(broken.number, connect(`wacid.${rand()}`));
  const chat = await until(async () => {
    const found = await chatOf(broken.organizationId);
    return found.mode === "human" && found;
  }, "the hand-over");
  assert.match(chat.variables.handoff.reason, /could not answer/);

  failOn = null;
  const quick = await business(t);
  const id = `wacid.${rand()}`;
  // Hung up while we were connecting, so Meta refuses the answer.
  const realSend = globalThis.fetch;
  t.after(() => { globalThis.fetch = realSend; });
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("/graph/") && String(init?.body).includes("pre_accept")) {
      await deliver(quick.number, terminate(id));
      throw new Error("The call is over");
    }
    return realSend(input, init);
  };
  await deliver(quick.number, connect(id));
  await until(() => steps().includes("meta:reject"), "the clean-up");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await chatOf(quick.organizationId)).mode, "ai");
});

test("blue ticks go to the last written message, never to a call", async (t) => {
  const { organizationId, number, id } = await liveCall(t);
  const conversation = await chatOf(organizationId);
  seen.length = 0;
  await showRead({ organizationId, conversation });
  assert.deepEqual(seen, []);
  await prisma.message.create({
    data: {
      organizationId, conversationId: conversation.id, contactId: conversation.contactId, phoneNumberId: number.id,
      direction: "inbound", type: "text", text: "hi", status: "received", externalMessageId: `wamid.${id}`, timestamp: new Date(Date.now() - 60_000),
    },
  });
  await showRead({ organizationId, conversation });
  assert.deepEqual(seen.map(({ body }) => body.message_id), [`wamid.${id}`]);
});

test("only a business the admin allowed gets calls, and Meta is switched with it", async (t) => {
  const { organizationId, number } = await business(t, { calls: false });
  const { update } = await import("../src/controllers/channelsController.js");
  const flip = (calls) => update({ auth: { organizationId }, params: { channel: "whatsapp" }, body: { calls } }, { status: () => ({ json: () => {} }), json: () => {} });
  const allow = (allowed) => prisma.organization.update({ where: { id: organizationId }, data: { settings: { callsAllowed: allowed } } });

  await allow(false);
  await assert.rejects(flip(true), /not part of your account/);
  await allow(true);
  await flip(true);
  const [asked] = seen;
  assert.ok(asked.path.endsWith(`/${number.phoneNumberId}/settings`));
  assert.deepEqual(asked.body, { calling: { status: "ENABLED" } });

  // Meta refuses: the switch must not claim that calls work.
  await flip(false);
  assert.deepEqual(seen.at(-1).body, { calling: { status: "DISABLED" } });
  failOn = "meta:undefined";
  await assert.rejects(flip(true), /Meta could not switch calling on/);
  const { settings } = await prisma.organization.findUnique({ where: { id: organizationId } });
  assert.equal(settings.channels.whatsapp.calls, false);
  failOn = null;

  // Taken away later: the call is left to ring out.
  await updateChannelSwitches({ organizationId, channel: "whatsapp", data: { calls: true } });
  await prisma.organization.update({ where: { id: organizationId }, data: { settings: { callsAllowed: false, channels: { whatsapp: { calls: true } } } } });
  seen.length = 0;
  const id = `wacid.${rand()}`;
  await deliver(number, connect(id));
  await until(async () => (await stateOf(id)) === "missed", "the missed call");
  assert.deepEqual(steps(), []);
});
