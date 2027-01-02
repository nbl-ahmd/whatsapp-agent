import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { removePhoneNumber } from "../src/services/whatsapp/accounts.js";
import { warnAboutToken, watchTokenExpiry } from "../src/services/whatsapp/lifecycle.js";
import { readSignupMessage } from "../../src/lib/facebookSignup.js";

const run = Math.random().toString(36).slice(2, 8);
const OURS = "our-app-secret";
const saved = { meta: { ...env.meta }, email: { ...env.email } };
const realFetch = globalThis.fetch;
let server;
let url;
let count = 0;
let sent = [];

before(async () => {
  env.meta.appSecret = OURS;
  Object.assign(env.email, { resendApiKey: "re_test", from: "Relura <a@example.com>" });
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  url = `http://127.0.0.1:${server.address().port}/api/webhooks/whatsapp`;
  globalThis.fetch = async (input, init = {}) => {
    const target = new URL(String(input));
    if (target.hostname === "127.0.0.1") return realFetch(input, init);
    sent.push({ host: target.hostname, path: target.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    return Response.json({ success: true, id: "x" });
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  Object.assign(env.meta, saved.meta);
  Object.assign(env.email, saved.email);
  server.close();
  await prisma.job.deleteMany({ where: { organization: { slug: { startsWith: `life-${run}` } } } });
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `life-${run}` } } });
  await prisma.$disconnect();
});

async function business({ waba, connectionMethod = "embedded_signup", secret = null, status = "CONNECTED" }) {
  count += 1;
  const organization = await prisma.organization.create({
    data: {
      name: "Shop",
      slug: `life-${run}-${count}`,
      users: { create: { email: `life-${run}-${count}@example.com`, name: "Owner", passwordHash: "x", role: "OWNER" } },
      ...(secret ? { credentialSettings: { create: { metaAppSecret: encryptSecret(secret) } } } : {}),
    },
  });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId: organization.id, name: "A", wabaId: waba, connectionMethod, accessToken: encryptSecret("EAA-t") },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId: organization.id,
      whatsappAccountId: account.id,
      phoneNumberId: `life-pn-${run}-${count}`,
      displayPhoneNumber: `+1555000${count}`,
      status,
    },
  });
  return {
    organizationId: organization.id,
    account,
    number,
    status: async () => (await prisma.whatsAppPhoneNumber.findUnique({ where: { id: number.id } })).status,
  };
}

let tick = 0;
async function news(entryId, value, secret) {
  tick += 1;
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: entryId, time: tick, changes: [{ field: "account_update", value }] }] });
  const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  return realFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": signature }, body });
}

test("removing us at Meta disconnects the number and emails the owner once", async () => {
  const waba = `w1-${run}`;
  const shop = await business({ waba });
  sent = [];
  // For partner news the entry id is our business; the customer's account is inside.
  const value = { event: "PARTNER_REMOVED", waba_info: { waba_id: waba }, disconnection_info: { reason: "CHANGE_NUMBER" } };
  assert.equal((await news("our-business", value, OURS)).status, 200);
  assert.equal(await shop.status(), "DISCONNECTED");
  await news("our-business", value, OURS);
  assert.equal(sent.filter((call) => call.host === "api.resend.com").length, 1);
  const event = await prisma.webhookEvent.findFirst({ where: { organizationId: shop.organizationId } });
  assert.deepEqual([event.eventType, event.status], ["ACCOUNT_UPDATED", "processed"]);

  await news(waba, { event: "ACCOUNT_RECONNECTED" }, OURS);
  assert.equal(await shop.status(), "CONNECTED");
});

test("a business cannot report another one as disconnected", async () => {
  const waba = `w2-${run}`;
  const victim = await business({ waba });
  const attacker = await business({ waba: `w3-${run}`, connectionMethod: "manual", secret: "attacker-secret" });
  // Accepted as signed, because the attacker's secret is real, but it speaks for nobody else.
  assert.equal((await news(waba, { event: "ACCOUNT_OFFBOARDED" }, "attacker-secret")).status, 200);
  assert.equal(await victim.status(), "CONNECTED");
  assert.equal((await news(waba, { event: "ACCOUNT_OFFBOARDED" }, "nobody")).status, 401);
  assert.equal(await attacker.status(), "CONNECTED");
});

test("in a business's own app, losing some partner is not losing us", async () => {
  const waba = `w4-${run}`;
  const shop = await business({ waba, connectionMethod: "manual", secret: "own-secret" });
  await news("x", { event: "PARTNER_REMOVED", waba_info: { waba_id: waba } }, "own-secret");
  assert.equal(await shop.status(), "CONNECTED");
  await news(waba, { event: "DISABLED_UPDATE", ban_info: { waba_ban_state: "DISABLE" } }, "own-secret");
  assert.equal(await shop.status(), "FLAGGED");
  await news(waba, { event: "DISABLED_UPDATE", ban_info: { waba_ban_state: "REINSTATE" } }, "own-secret");
  assert.equal(await shop.status(), "CONNECTED");
});

test("a number that was never activated stays pending when its account comes back", async () => {
  const waba = `w5-${run}`;
  const shop = await business({ waba, status: "PENDING" });
  await news(waba, { event: "ACCOUNT_RECONNECTED" }, OURS);
  assert.equal(await shop.status(), "PENDING");
});

test("the team is warned a week before the token ends, but not about a replaced token", async () => {
  const shop = await business({ waba: `w6-${run}` });
  const expiresAt = new Date(Date.now() + 30 * 86_400_000);
  const account = await prisma.whatsAppAccount.update({ where: { id: shop.account.id }, data: { tokenExpiresAt: expiresAt } });
  await watchTokenExpiry(account);
  await watchTokenExpiry(account);
  const jobs = await prisma.job.findMany({ where: { organizationId: shop.organizationId } });
  assert.equal(jobs.length, 1);
  assert.equal(Math.round((expiresAt - jobs[0].runAt) / 86_400_000), 7);

  sent = [];
  await warnAboutToken(jobs[0].payload);
  assert.equal(sent.length, 1);
  await prisma.whatsAppAccount.update({ where: { id: account.id }, data: { tokenExpiresAt: null } });
  await warnAboutToken(jobs[0].payload);
  assert.equal(sent.length, 1);
});

test("disconnecting the last number stops deliveries, unless it is the business's own app", async () => {
  const ours = await business({ waba: `w7-${run}` });
  const own = await business({ waba: `w8-${run}`, connectionMethod: "manual" });
  sent = [];
  for (const { organizationId, number } of [ours, own]) await removePhoneNumber({ organizationId, id: number.id });
  assert.deepEqual(sent.map(({ method, path }) => [method, path.replace(/^\/v[\d.]+/, "")]), [["DELETE", `/w7-${run}/subscribed_apps`]]);
});

test("the page believes only Meta about which number was chosen", () => {
  const data = JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { phone_number_id: "1", messaging_account_ids: ["2"] } });
  assert.deepEqual(readSignupMessage({ origin: "https://www.facebook.com", data }), { event: "FINISH", phoneNumberId: "1", wabaId: "2", error: null });
  for (const origin of ["https://evilfacebook.com", "https://facebook.com.evil.example", "http://www.facebook.com", "null"]) {
    assert.equal(readSignupMessage({ origin, data }), null);
  }
  assert.equal(readSignupMessage({ origin: "https://www.facebook.com", data: "not json" }), null);
});
