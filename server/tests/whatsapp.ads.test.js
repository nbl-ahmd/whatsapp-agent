import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { createAutomation } from "../src/services/automation/index.js";
import { createBooking } from "../src/services/bookings/service.js";
import { updateBookingSettings } from "../src/services/bookings/settings.js";
import { getAdReport, recordAdResult, sendAdResult, setAdSharing } from "../src/services/whatsapp/ads.js";
import { processInboundMessage } from "../src/services/webhooks/process.js";
import { processInboundEvent } from "../src/services/workers/index.js";

const run = Math.random().toString(36).slice(2, 8);
const realFetch = globalThis.fetch;
let calls = [];
let refuse = false;
let count = 0;

before(() => {
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ path: new URL(String(input)).pathname.replace(/^\/v[\d.]+/, ""), body: JSON.parse(init.body ?? "null") });
    if (refuse) return Response.json({ error: { message: "No permission", code: 200 } }, { status: 403 });
    return Response.json({ id: "dataset1", events_received: 1 });
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `ads-${run}` } } });
  await prisma.$disconnect();
});

const REFERRAL = { source_id: "ad9", source_type: "ad", source_url: "https://fb.me/x", headline: "Monsoon offer", ctwa_clid: "click-1" };

async function shop() {
  calls = [];
  const no = (count += 1);
  const { id: organizationId } = await prisma.organization.create({ data: { name: "Shop", slug: `ads-${run}-${no}` } });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "a", wabaId: `w-${run}-${no}`, accessToken: encryptSecret("EAA-t") },
  });
  const phoneNumber = await prisma.whatsAppPhoneNumber.create({
    data: { organizationId, whatsappAccountId: account.id, phoneNumberId: `ads-pn-${run}-${no}`, displayPhoneNumber: "+15550155", status: "CONNECTED", providerMode: "simulator" },
  });
  const write = (from, referral, id = Math.random()) =>
    processInboundMessage({
      phoneNumber,
      contacts: [],
      message: { from, id: `wamid.${run}.${no}.${id}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "Hi" }, ...(referral ? { referral } : {}) },
    });
  const jobs = (topic) => prisma.job.findMany({ where: { organizationId, topic } });
  return { organizationId, account, write, jobs };
}

test("a chat from an ad is counted once and starts its own rules", async () => {
  const { organizationId, write, jobs } = await shop();
  await createAutomation({
    organizationId,
    name: "Offer",
    trigger: "AD_CONVERSATION_STARTED",
    conditions: [{ type: "contains", value: "monsoon" }],
    actions: [{ type: "add_tag", tag: "monsoon" }],
    isActive: true,
  });
  const { contact } = await write("15550001", REFERRAL, 1);
  await write("15550001", REFERRAL, 1);
  await write("15550002");
  const events = (await jobs("webhook.event")).filter(({ payload }) => payload.type === "AD_CONVERSATION_STARTED");
  assert.equal(events.length, 1);
  await processInboundEvent(events[0].payload);
  assert.deepEqual((await prisma.contact.findUnique({ where: { id: contact.id } })).tags, ["monsoon"]);
  const { ads } = await getAdReport({ organizationId });
  assert.deepEqual(ads.map(({ headline, people, forms, bookings }) => [headline, people, forms, bookings]), [["Monsoon offer", 1, 0, 0]]);
});

test("a booking counts for the ad, and Meta hears nothing until sharing is on", async () => {
  const { organizationId, account, write, jobs } = await shop();
  const { contact } = await write("15550001", REFERRAL);
  const other = (await write("15550002")).contact;
  await updateBookingSettings({ organizationId, data: { enabled: true, services: [{ name: "Cut", kind: "slot", times: ["10:00", "11:00"], capacity: 5 }] } });
  const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const book = (contactId, time) => createBooking({ organizationId, contactId, args: { service: "cut", date, time } });
  await book(contact.id, "10:00");
  await book(contact.id, "10:00");
  await book(other.id, "10:00");
  assert.equal((await getAdReport({ organizationId })).ads[0].bookings, 1);
  assert.deepEqual([calls.length, (await jobs("ad.result")).length], [0, 0]);

  await setAdSharing({ organizationId, accountId: account.id, share: true });
  assert.equal(calls[0].path, `/${account.wabaId}/dataset`);
  await book(contact.id, "11:00");
  const [job] = await jobs("ad.result");
  await sendAdResult(job.payload);
  await sendAdResult(job.payload);
  const sent = calls.filter(({ path }) => path === "/dataset1/events");
  assert.equal(sent.length, 1);
  const [{ event_time: _time, ...event }] = sent[0].body.data;
  assert.deepEqual(event, {
    event_name: "QualifiedLead",
    action_source: "business_messaging",
    messaging_channel: "whatsapp",
    user_data: { whatsapp_business_account_id: account.wabaId, ctwa_clid: "click-1" },
  });
});

test("switching sharing off stops what is waiting, and a refusal is not repeated", async () => {
  const { organizationId, account, write, jobs } = await shop();
  const { contact } = await write("15550001", REFERRAL);
  await setAdSharing({ organizationId, accountId: account.id, share: true });
  const result = (key) => recordAdResult({ organizationId, contactId: contact.id, event: "LeadSubmitted", key: `${run}-${key}` });
  await result("a");
  await result("a");
  await setAdSharing({ organizationId, accountId: account.id, share: false });
  const [first, ...more] = await jobs("ad.result");
  assert.equal(more.length, 0);
  calls = [];
  await sendAdResult(first.payload);
  assert.equal(calls.length, 0);

  await setAdSharing({ organizationId, accountId: account.id, share: true });
  await result("b");
  refuse = true;
  const second = (await jobs("ad.result")).find(({ id }) => id !== first.id);
  await sendAdResult(second.payload);
  await sendAdResult(second.payload);
  await assert.rejects(setAdSharing({ organizationId, accountId: account.id, share: true }));
  refuse = false;
  assert.equal(calls.filter(({ path }) => path.endsWith("/events")).length, 1);
  assert.equal((await getAdReport({ organizationId })).ads[0].failed, 1);
});

test("a tap is credited for seven days, and never across businesses", async () => {
  const one = await shop();
  const two = await shop();
  const { contact } = await one.write("15550001", REFERRAL);
  await recordAdResult({ organizationId: two.organizationId, contactId: contact.id, event: "LeadSubmitted", key: `${run}-x` });
  await prisma.adClick.updateMany({ where: { contactId: contact.id }, data: { at: new Date(Date.now() - 8 * 86_400_000) } });
  await recordAdResult({ organizationId: one.organizationId, contactId: contact.id, event: "LeadSubmitted", key: `${run}-y` });
  assert.equal(await prisma.adResult.count({ where: { click: { contactId: contact.id } } }), 0);
  await assert.rejects(setAdSharing({ organizationId: two.organizationId, accountId: one.account.id, share: true }), /not found/);
});
