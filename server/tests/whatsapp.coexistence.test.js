import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { getPlanUsage } from "../src/services/plans/index.js";
import { activatePhoneNumber } from "../src/services/whatsapp/accounts.js";
import { importHistory, requestSync, syncBusinessApp } from "../src/services/whatsapp/coexistence.js";

const run = Math.random().toString(36).slice(2, 8);
const SECRET = "coexistence-secret";
const saved = { ...env.meta };
const realFetch = globalThis.fetch;
const CUSTOMER = "919800000001";
let server;
let count = 0;
let calls = [];
let refuse = null;

before(async () => {
  env.meta.appSecret = SECRET;
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1") return realFetch(input, init);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path: url.pathname.replace(/^\/v[\d.]+/, ""), body });
    if (refuse === body?.sync_type) return Response.json({ error: { message: "later" } }, { status: 500 });
    return Response.json({ messaging_product: "whatsapp", request_id: "r1" });
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  Object.assign(env.meta, saved);
  server.close();
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `coex-${run}` } } });
  await prisma.$disconnect();
});

async function shop() {
  count += 1;
  const { id: organizationId } = await prisma.organization.create({ data: { name: "Shop", slug: `coex-${run}-${count}` } });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "A", wabaId: `w-${run}-${count}`, connectionMethod: "embedded_signup", accessToken: encryptSecret("EAA-t") },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `coex-pn-${run}-${count}`,
      displayPhoneNumber: "+91 98111 11111",
      status: "CONNECTED",
      onBusinessApp: true,
    },
  });
  const deliver = (field, value) => {
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: account.wabaId, changes: [{ field, value: { messaging_product: "whatsapp", metadata: { phone_number_id: number.phoneNumberId }, ...value } }] }],
    });
    return realFetch(`http://127.0.0.1:${server.address().port}/api/webhooks/whatsapp`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}` },
      body,
    });
  };
  const jobs = (topic) => prisma.job.findMany({ where: { organizationId, ...(topic ? { topic } : {}) } });
  return { organizationId, account, number, deliver, jobs };
}

const now = () => String(Math.floor(Date.now() / 1000));

test("a reply typed on the phone is saved and takes the chat over from the AI", async () => {
  const { organizationId, deliver, jobs } = await shop();
  await deliver("messages", { contacts: [{ wa_id: CUSTOMER }], messages: [{ id: `in-${run}`, from: CUSTOMER, timestamp: now(), type: "text", text: { body: "Open today?" } }] });
  const before = (await jobs()).length;
  const echo = { from: "919811111111", to: CUSTOMER, id: `echo-${run}`, timestamp: now(), type: "text", text: { body: "Yes, until 9" } };
  for (let i = 0; i < 2; i += 1) assert.equal((await deliver("smb_message_echoes", { message_echoes: [echo], n: i })).status, 200);

  const [chat, ...others] = await prisma.conversation.findMany({ where: { organizationId }, include: { messages: { orderBy: { createdAt: "asc" } } } });
  assert.equal(others.length, 0);
  assert.deepEqual([chat.mode, chat.unreadCount, chat.lastMessagePreview], ["human", 0, "Yes, until 9"]);
  assert.deepEqual(chat.messages.map((m) => [m.direction, m.origin, m.text]), [["inbound", null, "Open today?"], ["outbound", "phone", "Yes, until 9"]]);
  assert.equal((await jobs()).length, before, "nobody is asked to answer it");
  assert.equal((await getPlanUsage(organizationId)).items.find((item) => item.key === "monthlyMessages").used, 0, "it does not use up the plan");
});

test("old chats are imported once, in order, without waking anything", async () => {
  const { organizationId, number, deliver, jobs } = await shop();
  const message = (id, from, at, body) => ({ id: `${id}-${run}`, from, timestamp: String(at), type: "text", text: { body }, history_context: { status: "READ" } });
  const batch = (chunk, messages) => ({ history: [{ metadata: { phase: 1, chunk_order: chunk, progress: chunk === 2 ? 100 : 50 }, threads: [{ id: CUSTOMER, context: { wa_id: CUSTOMER }, messages }] }] });
  // The later batch arrives first.
  await deliver("history", batch(2, [message("h3", CUSTOMER, 1_790_000_300, "Thanks")]));
  await deliver("history", batch(1, [message("h1", CUSTOMER, 1_790_000_100, "Price?"), message("h2", "919811111111", 1_790_000_200, "500")]));

  const queued = await jobs("whatsapp.history");
  assert.equal(queued.length, 2);
  for (const job of [...queued, queued[0]]) await importHistory(job.payload);

  const [chat] = await prisma.conversation.findMany({ where: { organizationId }, include: { messages: { orderBy: { timestamp: "asc" } } } });
  assert.deepEqual(chat.messages.map((m) => [m.direction, m.text, m.status, m.origin]), [
    ["inbound", "Price?", "received", "history"],
    ["outbound", "500", "read", "history"],
    ["inbound", "Thanks", "received", "history"],
  ]);
  assert.deepEqual([chat.mode, chat.unreadCount, chat.lastMessagePreview], ["ai", 0, "Thanks"]);
  assert.equal((await jobs("webhook.event")).length, 0);

  // Another business's number in the job finds nothing.
  const other = await shop();
  await importHistory({ organizationId: other.organizationId, phoneNumberId: number.id, eventId: queued[0].payload.eventId });
  assert.equal(await prisma.message.count({ where: { organizationId: other.organizationId } }), 0);
});

test("an owner who keeps old chats private is not an error", async () => {
  const { organizationId, deliver, jobs } = await shop();
  await deliver("history", { history: [{ errors: [{ code: 2593109, title: "declined" }] }] });
  await importHistory((await jobs("whatsapp.history"))[0].payload);
  assert.equal(await prisma.auditLog.count({ where: { organizationId, action: "whatsapp.history.declined" } }), 1);
});

test("names from the phone fill gaps but never replace a name set here", async () => {
  const { organizationId, deliver } = await shop();
  await prisma.contact.create({ data: { organizationId, waId: "919800000002", name: "VIP Anu" } });
  const person = (phone_number, full_name, action = "add") => ({ type: "contact", action, contact: { phone_number, full_name } });
  await deliver("smb_app_state_sync", { state_sync: [person("919800000002", "Anu"), person("+91 98000 00003", "Ravi"), person("919800000004", "Gone", "remove"), { type: "contact", action: "add", contact: { username: "x" } }] });
  const contacts = await prisma.contact.findMany({ where: { organizationId }, orderBy: { waId: "asc" } });
  assert.deepEqual(contacts.map((c) => [c.waId, c.name]), [["919800000002", "VIP Anu"], ["919800000003", "Ravi"]]);
});

test("contacts and old chats are each asked for once, and a refusal is retried", async () => {
  const { account, number, organizationId, jobs } = await shop();
  await requestSync(account);
  const [{ payload }] = await jobs("whatsapp.sync");
  calls = [];
  refuse = "history";
  await assert.rejects(syncBusinessApp(payload));
  refuse = null;
  await syncBusinessApp(payload);
  await syncBusinessApp(payload);
  assert.deepEqual(calls.map((call) => call.body.sync_type), ["smb_app_state_sync", "history", "history"]);
  await requestSync(account);
  assert.equal((await jobs("whatsapp.sync")).length, 1);
  // Registering would throw the owner out of their own app.
  await assert.rejects(activatePhoneNumber({ organizationId, id: number.id, pin: "123456" }), /already active/);
});
