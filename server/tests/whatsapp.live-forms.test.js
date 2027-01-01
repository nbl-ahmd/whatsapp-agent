import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { constants, createCipheriv, createDecipheriv, createHmac, publicEncrypt, randomBytes } from "node:crypto";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { updateBookingSettings } from "../src/services/bookings/settings.js";
import { LIVE_BOOKING_JSON } from "../src/services/forms/live-booking.js";
import { createPresetForm } from "../src/services/forms/presets.js";
import { sendFlowMessage } from "../src/services/messages/outbound.js";

const run = Math.random().toString(36).slice(2, 8);
const SECRET = "live-forms-secret";
const savedSecret = env.meta.appSecret;
const realFetch = globalThis.fetch;
let server;
let base;
let calls = [];
let count = 0;

before(async () => {
  env.meta.appSecret = SECRET;
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  base = `http://127.0.0.1:${server.address().port}`;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1") return realFetch(input, init);
    calls.push({ path: url.pathname.replace(/^\/v[\d.]+/, ""), body: init.body ? JSON.parse(init.body) : null });
    count += 1;
    return Response.json({ id: `flow-${run}-${count}`, success: true, messages: [{ id: `wamid.${run}.${count}` }] });
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  env.meta.appSecret = savedSecret;
  server.close();
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `live-${run}` } } });
  await prisma.$disconnect();
});

const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** A business with a live form sent to one customer, and a phone that talks Meta's protocol. */
async function shop({ capacity = 1 } = {}) {
  calls = [];
  count += 1;
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Clinic", slug: `live-${run}-${count}`, settings: { timezone: "Asia/Kolkata" } },
  });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "a", wabaId: `w-${run}-${count}`, connectionMethod: "embedded_signup", accessToken: encryptSecret("EAA-t") },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: { organizationId, whatsappAccountId: account.id, phoneNumberId: `live-pn-${run}-${count}`, displayPhoneNumber: "+15550166", status: "CONNECTED" },
  });
  const create = () => createPresetForm({ organizationId, preset: "live_booking", phoneNumberId: number.phoneNumberId, baseUrl: "https://api.example.test" });
  await assert.rejects(create(), /Switch bookings on/);
  await updateBookingSettings({
    organizationId,
    data: { enabled: true, services: [{ name: "Check-up", kind: "slot", times: ["10:00", "11:00"], capacity, price: 0 }, { name: "Room", kind: "stay", capacity: 1, price: 10 }] },
  });
  const { flow } = await create();
  const publicKey = calls.find(({ path }) => path.endsWith("/whatsapp_business_encryption")).body.business_public_key;
  const send = async (to) => {
    const { message } = await sendFlowMessage({ organizationId, phoneNumberId: number.phoneNumberId, to, flowId: flow.id, bodyText: "Book" });
    return message.interactive.action.parameters;
  };

  async function ask(request, { secret = SECRET, key = publicKey } = {}) {
    const aes = randomBytes(16);
    const iv = randomBytes(16);
    const cipher = createCipheriv("aes-128-gcm", aes, iv);
    const sealed = Buffer.concat([cipher.update(JSON.stringify({ version: "3.0", ...request })), cipher.final(), cipher.getAuthTag()]);
    const body = JSON.stringify({
      encrypted_flow_data: sealed.toString("base64"),
      encrypted_aes_key: publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, aes).toString("base64"),
      initial_vector: iv.toString("base64"),
    });
    const response = await realFetch(`${base}/api/webhooks/whatsapp/forms/${account.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` },
      body,
    });
    const text = await response.text();
    if (![200, 427].includes(response.status)) return { status: response.status };
    const bytes = Buffer.from(text, "base64");
    const decipher = createDecipheriv("aes-128-gcm", aes, Buffer.from(iv.map((b) => ~b)));
    decipher.setAuthTag(bytes.subarray(-16));
    return { status: response.status, ...JSON.parse(Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString()) };
  }
  return { organizationId, account, number, flow, send, ask, publicKey };
}

test("a customer sees free times and books one, once", async () => {
  const { organizationId, account, flow, send, ask } = await shop();
  const made = calls.find(({ path }) => path.endsWith("/flows")).body;
  assert.equal(made.endpoint_uri, `https://api.example.test/api/webhooks/whatsapp/forms/${account.id}`);
  const stored = await prisma.whatsAppAccount.findUnique({ where: { id: account.id } });
  assert.match(stored.flowPrivateKey, /^enc\.v1:/);

  const parameters = await send("15550001");
  assert.deepEqual([parameters.flow_action, parameters.flow_id], ["data_exchange", flow.id]);
  const flow_token = parameters.flow_token;
  const first = await ask({ action: "INIT", flow_token });
  assert.equal(first.screen, "DAY");
  assert.deepEqual(first.data.services, [{ id: "check-up", title: "Check-up" }], "no overnight stays");

  const choice = { service: "check-up", date: inDays(3), guests: "1" };
  const times = await ask({ action: "data_exchange", screen: "DAY", flow_token, data: choice });
  assert.deepEqual([times.screen, times.data.times.map(({ id }) => id)], ["TIME", ["10:00", "11:00"]]);
  const stamped = await ask({ action: "data_exchange", screen: "DAY", flow_token, data: { ...choice, date: String(Date.parse(choice.date)) } });
  assert.deepEqual(stamped.data, times.data);

  const other = await prisma.contact.create({ data: { organizationId, waId: "15550009" } });
  const book = { action: "data_exchange", screen: "TIME", flow_token, data: { ...choice, time: "10:00", name: "Asha", contactId: other.id } };
  const done = await ask(book);
  await ask(book);
  assert.equal(done.screen, "SUCCESS");
  const bookings = await prisma.booking.findMany({ where: { organizationId }, include: { contact: true } });
  assert.deepEqual(bookings.map((row) => [row.contact.waId, row.guestName]), [["15550001", "Asha"]]);
  const { params } = done.data.extension_message_response;
  assert.deepEqual([params.flow_token, params.booking_reference], [flow_token, bookings[0].reference]);

  // The next customer no longer sees that time, and cannot take it anyway.
  const next = (await send("15550002")).flow_token;
  const left = await ask({ action: "data_exchange", screen: "DAY", flow_token: next, data: choice });
  assert.deepEqual(left.data.times.map(({ id }) => id), ["11:00"]);
  const late = await ask({ ...book, flow_token: next });
  assert.equal(late.screen, "TIME");
  assert.match(late.data.error_message, /booked/i);
  await ask({ ...book, flow_token: next, data: { ...book.data, time: "11:00" } });
  const third = (await send("15550003")).flow_token;
  const full = await ask({ action: "data_exchange", screen: "DAY", flow_token: third, data: choice });
  assert.deepEqual([full.screen, /Nothing is free/.test(full.data.error_message)], ["DAY", true]);
  const gone = await ask({ ...book, flow_token: third });
  assert.match(gone.data.error_message, /Go back/);
  assert.equal(await prisma.booking.count({ where: { organizationId } }), 2);
});

test("every screen we send has exactly the data its layout names", async () => {
  const { send, ask } = await shop();
  const { flow_token } = await send("15550001");
  const day = await ask({ action: "INIT", flow_token });
  const time = await ask({ action: "data_exchange", screen: "DAY", flow_token, data: { service: "check-up", date: inDays(2), guests: "1" } });
  for (const answer of [day, time]) {
    const screen = LIVE_BOOKING_JSON.screens.find(({ id }) => id === answer.screen);
    const used = [...JSON.stringify(screen.layout).matchAll(/\$\{data\.(\w+)\}/g)].map(([, name]) => name);
    assert.deepEqual(Object.keys(answer.data).sort(), Object.keys(screen.data).sort());
    for (const name of used) assert.ok(name in screen.data, name);
  }
});

test("only Meta, with our key and an open form, gets an answer", async () => {
  const one = await shop();
  const two = await shop();
  assert.deepEqual(await one.ask({ action: "ping" }), { status: 200, data: { status: "active" } });
  assert.equal((await one.ask({ action: "ping" }, { secret: "wrong" })).status, 432);
  assert.equal((await one.ask({ action: "ping" }, { key: two.publicKey })).status, 421);
  const { flow_token } = await one.send("15550001");
  assert.equal((await two.ask({ action: "INIT", flow_token })).status, 427, "another business's form");
  assert.equal((await one.ask({ action: "INIT", flow_token: "made-up" })).status, 427);
  assert.equal((await one.ask({ action: "INIT" })).status, 427);
  await prisma.flowSubmission.update({ where: { token: flow_token }, data: { completedAt: new Date() } });
  assert.equal((await one.ask({ action: "INIT", flow_token })).status, 427, "already filled in");
  const unknown = await realFetch(`${base}/api/webhooks/whatsapp/forms/nope`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
  assert.equal(unknown.status, 404);
});
