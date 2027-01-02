import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { createToken } from "../src/lib/tokens.js";
import { connectMetaNumber } from "../src/services/whatsapp/accounts.js";
import { connectFromSignup, getSignupSetup } from "../src/services/whatsapp/embedded-signup.js";
import { resolveAccessTokenForAccount } from "../src/services/whatsapp/credentials.js";
import { authorizeWhatsAppDelivery, updateCredentialSettings } from "../src/services/settings/index.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";

const TOKEN = "EAAG-signup-business-token";
const CODE = "signup-code-123";
const PLATFORM_SECRET = "platform-app-secret";
const BOTH = ["whatsapp_business_management", "whatsapp_business_messaging"];
const run = Math.random().toString(36).slice(2, 8);
const before = { ...env.meta };
const realFetch = globalThis.fetch;
let count = 0;

beforeEach(() => {
  Object.assign(env.meta, {
    appId: "app1",
    appSecret: PLATFORM_SECRET,
    embeddedSignupConfigId: "config1",
    embeddedSignupOpen: true,
    verifyToken: "platform-verify",
    accessToken: "EAAG-platform-own-token",
    blockedNumbers: "",
  });
});

after(async () => {
  Object.assign(env.meta, before);
  globalThis.fetch = realFetch;
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `signup-${run}` } } });
  await prisma.$disconnect();
});

async function setup(t, { accountType = "byok" } = {}) {
  count += 1;
  const organization = await prisma.organization.create({
    data: { name: "Signup", slug: `signup-${run}-${count}`, accountType },
  });
  const waba = `waba-${run}-${count}`;
  const pn = `pn-${run}-${count}`;
  return { organizationId: organization.id, waba, pn, ...mockMeta(t, { waba, pn }) };
}

/** Stand-in for Meta. `state` changes what it answers; calls to our own server pass through. */
function mockMeta(t, { waba, pn }) {
  const number = (id) => ({ id, display_phone_number: "+1 555 000 7001", verified_name: "Shop", status: "PENDING", is_on_biz_app: false });
  const state = { scopes: BOTH, numbers: [number(pn)], wabas: [waba], exchange: { access_token: TOKEN, token_type: "bearer" }, subscribe: { success: true } };
  const calls = [];
  const refuse = (message) => ({ status: 400, error: { code: 100, message } });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1") return realFetch(input, init);
    const path = url.pathname.replace(/^\/v[\d.]+/, "");
    const method = init.method ?? "GET";
    calls.push({ path, method, query: url.searchParams, auth: init.headers?.Authorization });
    const answers = {
      "/oauth/access_token": state.exchange,
      "/debug_token": {
        data: {
          is_valid: true,
          scopes: state.scopes,
          granular_scopes: state.scopes.map((scope) => ({ scope, target_ids: state.wabas })),
        },
      },
      [`/${waba}`]: { id: waba, name: "Shop account" },
      [`/${waba}/phone_numbers`]: { data: state.numbers },
      [`/${waba}/message_templates`]: { data: [] },
      [`/${waba}/subscribed_apps`]: method === "POST" ? state.subscribe : { data: [{ id: "app1", name: "Relura" }] },
      ...Object.fromEntries(state.numbers.map((entry) => [`/${entry.id}`, entry])),
    };
    const answer = answers[path] ?? refuse("Unsupported get request.");
    return new Response(JSON.stringify(answer.error ? { error: answer.error } : answer), { status: answer.error ? answer.status : 200 });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  return { state, calls, number, refuse };
}

const saved = (organizationId) =>
  prisma.whatsAppAccount.findMany({ where: { organizationId }, include: { phoneNumbers: true } });
const sign = (body, secret) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

test("connects the number with the customer's own token, kept encrypted on the account", async (t) => {
  const { organizationId, waba, pn, state, calls } = await setup(t);
  state.exchange.expires_in = 3600;
  const result = await connectFromSignup({ organizationId, code: CODE, phoneNumberId: pn, wabaId: waba });

  assert.equal(result.phoneNumber.phoneNumberId, pn);
  assert.equal(result.subscribed, true);
  assert.equal(result.needsActivation, true);

  const exchange = calls.find((call) => call.path === "/oauth/access_token");
  assert.deepEqual(Object.fromEntries(exchange.query), { client_id: "app1", client_secret: PLATFORM_SECRET, code: CODE });
  assert.ok(calls.every((call) => !call.path.endsWith("/register")), "the owner chooses the PIN, later");

  const [account] = await saved(organizationId);
  assert.equal(account.connectionMethod, "embedded_signup");
  assert.match(account.accessToken, /^enc\.v1:/);
  assert.ok(account.tokenExpiresAt > new Date());
  assert.equal(await resolveAccessTokenForAccount(account), TOKEN);
  // The organization's own keys are a different app's: they stay as they were.
  assert.equal(await prisma.organizationSettings.count({ where: { organizationId } }), 0);

  const audits = await prisma.auditLog.findMany({ where: { organizationId } });
  const shown = JSON.stringify([result, audits]);
  for (const secret of [TOKEN, CODE, PLATFORM_SECRET, account.accessToken]) assert.ok(!shown.includes(secret));
});

test("the connection check passes without the organization having keys of its own", async (t) => {
  const { organizationId, pn, state } = await setup(t);
  state.numbers[0].status = "CONNECTED";
  const { diagnostics, needsActivation } = await connectFromSignup({ organizationId, code: CODE, phoneNumberId: pn });
  assert.equal(needsActivation, false);
  assert.deepEqual(diagnostics.checks.filter((entry) => entry.status === "error"), []);
});

test("our app secret is trusted for a signed-up number, and not for the same business's own-app number", async (t) => {
  const { organizationId, pn } = await setup(t);
  await connectFromSignup({ organizationId, code: CODE, phoneNumberId: pn });
  await updateCredentialSettings({ organizationId, data: { meta: { appSecret: "own-app-secret" } } });
  const manual = `manual-${pn}`;
  const own = await prisma.whatsAppAccount.create({ data: { organizationId, name: "Own app", wabaId: `own-${pn}` } });
  await prisma.whatsAppPhoneNumber.create({
    data: { organizationId, whatsappAccountId: own.id, phoneNumberId: manual, displayPhoneNumber: "+15550007002" },
  });

  const rawBody = JSON.stringify({ any: "payload" });
  const ask = (phoneNumberIds, secret) =>
    authorizeWhatsAppDelivery({ rawBody, signature: sign(rawBody, secret), phoneNumberIds });

  assert.equal((await ask([pn], PLATFORM_SECRET)).ok, true);
  assert.equal((await ask([pn], "own-app-secret")).ok, false);
  assert.equal((await ask([manual], PLATFORM_SECRET)).ok, false);
  assert.equal((await ask([manual], "own-app-secret")).ok, true);
  assert.deepEqual([...(await ask([pn, manual], PLATFORM_SECRET)).untrusted], [manual]);
});

test("ids from the browser cannot name a number the token does not open", async (t) => {
  const { organizationId, pn } = await setup(t);
  for (const hints of [{ phoneNumberId: "someone-elses" }, { wabaId: "someone-elses" }, { phoneNumberId: pn, wabaId: "other" }]) {
    await assert.rejects(connectFromSignup({ organizationId, code: CODE, ...hints }), /did not give us access/);
  }
  assert.deepEqual(await saved(organizationId), []);
});

test("without an id, one shared number is used and several are refused", async (t) => {
  const { organizationId, pn, state, number } = await setup(t);
  state.numbers.push(number(`${pn}-b`));
  await assert.rejects(connectFromSignup({ organizationId, code: CODE }), /several numbers/);
  state.numbers.pop();
  assert.equal((await connectFromSignup({ organizationId, code: CODE })).phoneNumber.phoneNumberId, pn);
});

test("refusals save nothing: another business's number, a blocked one, the Business app, a full plan", async (t) => {
  const first = await setup(t);
  await connectFromSignup({ organizationId: first.organizationId, code: CODE });
  const other = await prisma.organization.create({ data: { name: "Other", slug: `signup-${run}-other-${count}` } });
  const attempt = () => connectFromSignup({ organizationId: other.id, code: CODE });

  await assert.rejects(attempt(), /connected to another organization/);
  env.meta.blockedNumbers = "15550007001";
  await assert.rejects(attempt(), /blocked/);
  env.meta.blockedNumbers = "";
  first.state.numbers[0].is_on_biz_app = true;
  await assert.rejects(attempt(), /WhatsApp Business app/);
  assert.deepEqual(await saved(other.id), []);

  // The trial plan allows one number, and this business has it.
  first.state.numbers = [first.number(`${first.pn}-second`)];
  await assert.rejects(connectFromSignup({ organizationId: first.organizationId, code: CODE }), /plan's limit/);
  const [account] = await saved(first.organizationId);
  assert.equal(account.phoneNumbers.length, 1);
});

test("a missing permission is refused before anything is saved", async (t) => {
  const { organizationId, state } = await setup(t);
  state.scopes = [BOTH[0]];
  await assert.rejects(connectFromSignup({ organizationId, code: CODE }), /every permission/);
  assert.deepEqual(await saved(organizationId), []);
});

test("a failed subscription keeps the connection, since the code cannot be used again", async (t) => {
  const { organizationId, state, refuse } = await setup(t);
  state.subscribe = refuse("Not now");
  assert.equal((await connectFromSignup({ organizationId, code: CODE })).subscribed, false);
  const [account] = await saved(organizationId);
  assert.equal(await resolveAccessTokenForAccount(account), TOKEN);
});

test("a used code is explained, and no error carries the code or the app secret", async (t) => {
  const { organizationId, state, refuse } = await setup(t);
  state.exchange = refuse("This authorization code has been used.");
  await assert.rejects(connectFromSignup({ organizationId, code: CODE }), (error) => {
    assert.equal(error.statusCode, 400);
    assert.match(error.message, /Open the Meta window again/);
    const shown = JSON.stringify({ ...error, message: error.message });
    assert.ok(!shown.includes(CODE) && !shown.includes(PLATFORM_SECRET));
    return true;
  });
});

test("signing up again renews the token; pasting a token moves the account to the business's own app", async (t) => {
  const { organizationId, waba, pn, state } = await setup(t);
  await connectFromSignup({ organizationId, code: CODE });
  state.exchange = { access_token: "EAAG-renewed" };
  await connectFromSignup({ organizationId, code: CODE });
  let accounts = await saved(organizationId);
  assert.equal(accounts.length, 1);
  assert.equal(await resolveAccessTokenForAccount(accounts[0]), "EAAG-renewed");

  await connectMetaNumber({ organizationId, accessToken: "EAAG-own", wabaId: waba, phoneNumberId: pn });
  accounts = await saved(organizationId);
  assert.equal(accounts[0].connectionMethod, "manual");
  assert.equal(await resolveAccessTokenForAccount(accounts[0]), "EAAG-own");
});

test("over HTTP: admins only, own organization only, and off until it is configured", async (t) => {
  const { organizationId, pn } = await setup(t);
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  t.after(() => new Promise((done) => server.close(done)));
  const url = `http://127.0.0.1:${server.address().port}/api/whatsapp/meta/embedded-signup`;
  const login = async (role) => {
    const user = await prisma.user.create({ data: { organizationId, email: `${role}-${run}@signup.test`.toLowerCase(), role } });
    return createToken({ userId: user.id, organizationId, role, sessionVersion: user.sessionVersion });
  };
  const call = (token, body) =>
    fetch(url, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body && JSON.stringify(body),
    });
  const owner = await login("OWNER");
  const agent = await login("AGENT");

  assert.equal((await call(null, { code: CODE })).status, 401);
  assert.equal((await call(agent, { code: CODE })).status, 403);

  const setupText = await (await call(owner)).text();
  assert.deepEqual(JSON.parse(setupText).data, {
    available: true, appId: "app1", configId: "config1", graphApiVersion: env.meta.graphApiVersion, coexistence: false,
  });
  assert.ok(!setupText.includes(PLATFORM_SECRET));

  env.meta.embeddedSignupConfigId = "";
  assert.deepEqual((await (await call(owner)).json()).data, { available: false });
  assert.equal((await call(owner, { code: CODE })).status, 403);
  env.meta.embeddedSignupConfigId = "config1";

  assert.equal((await call(owner, {})).status, 400);
  const done = await call(owner, { code: CODE, phoneNumberId: pn, organizationId: "someone-else" });
  assert.equal(done.status, 201);
  assert.ok(!(await done.text()).includes(TOKEN));
  assert.equal((await saved(organizationId)).length, 1);
});

test("until Meta approves the app, only the people who run the service can sign up", async (t) => {
  const { organizationId, pn, calls } = await setup(t);
  env.meta.embeddedSignupOpen = false;
  assert.deepEqual(getSignupSetup({ user: { isOperator: false } }), { available: false });
  await assert.rejects(connectFromSignup({ organizationId, code: CODE, phoneNumberId: pn, user: {} }), /not available yet/);
  assert.equal(calls.length, 0);
  assert.equal(getSignupSetup({ user: { isOperator: true } }).available, true);
  await connectFromSignup({ organizationId, code: CODE, phoneNumberId: pn, user: { isOperator: true } });
});
