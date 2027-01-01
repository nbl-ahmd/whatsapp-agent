import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { env } from "../src/config/env.js";
import { listMetaAccounts } from "../src/services/whatsapp/accounts.js";
import { findTokenAccounts } from "../src/services/whatsapp/token-accounts.js";
import { updateCredentialSettings } from "../src/services/settings/index.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";
after(() => prisma.$disconnect());

const TOKEN = "EAAG-lookup-token";
const BOTH = ["whatsapp_business_management", "whatsapp_business_messaging"];
const refused = { status: 400, error: { code: 100, error_subcode: 33, message: "Unsupported get request." } };

/** Answer Graph calls by path; anything not listed is refused the way Meta refuses an unknown ID. */
function mockMeta(t, answers) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+/, "");
    const auth = init.headers.Authorization.replace("Bearer ", "");
    calls.push({ path, auth });
    const found = typeof answers[path] === "function" ? answers[path](auth) : answers[path];
    const answer = found ?? refused;
    return new Response(JSON.stringify(answer.error ? { error: answer.error } : answer), { status: answer.status ?? 200 });
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

const token = (scopes, targets) => ({
  data: { is_valid: true, scopes, granular_scopes: scopes.map((scope) => ({ scope, ...(targets ? { target_ids: targets } : {}) })) },
});
const waba = (id) => ({
  [`/${id}`]: { id, name: `Account ${id}` },
  [`/${id}/phone_numbers`]: { data: [{ id: `p${id}`, display_phone_number: "+15550001001", verified_name: "Shop" }] },
});
const find = (extra = {}) => findTokenAccounts({ token: TOKEN, options: { accessToken: TOKEN }, ...extra });

test("lists the accounts Meta names for the token, with their numbers", async (t) => {
  mockMeta(t, { "/debug_token": token(BOTH, ["11", "12"]), ...waba("11"), ...waba("12") });
  const { accounts, problem } = await find();
  assert.deepEqual(accounts.map((a) => a.id), ["11", "12"]);
  assert.equal(accounts[0].numbers[0].id, "p11");
  assert.equal(problem, null);
});

test("an account Meta names but does not open is not offered", async (t) => {
  mockMeta(t, { "/debug_token": token(BOTH, ["11", "99"]), ...waba("11") });
  assert.deepEqual((await find()).accounts.map((a) => a.id), ["11"]);
});

test("a token without an account says to assign one", async (t) => {
  mockMeta(t, { "/debug_token": token(BOTH), "/me/businesses": { data: [] } });
  const result = await find();
  assert.deepEqual(result.accounts, []);
  assert.match(result.problem, /Assign assets/);
});

test("missing permissions are named, and sending alone does not hide the accounts", async (t) => {
  mockMeta(t, { "/debug_token": token(["business_management"]) });
  assert.match((await find()).problem, /whatsapp_business_management and whatsapp_business_messaging/);
  mockMeta(t, { "/debug_token": token([BOTH[0]], ["11"]), ...waba("11") });
  const result = await find();
  assert.equal(result.accounts.length, 1);
  assert.match(result.problem, /whatsapp_business_messaging/);
});

test("a token that is not limited to accounts is looked up through its businesses", async (t) => {
  mockMeta(t, {
    "/debug_token": token(BOTH),
    "/me/businesses": { data: [{ id: "b1" }] },
    "/b1/owned_whatsapp_business_accounts": { data: [{ id: "11" }] },
    "/b1/client_whatsapp_business_accounts": { data: [{ id: "11" }, { id: "12" }] },
    ...waba("11"),
    ...waba("12"),
  });
  assert.deepEqual((await find()).accounts.map((a) => a.id), ["11", "12"]);
});

test("uses the app's own token when Meta will not let a token describe itself", async (t) => {
  const calls = mockMeta(t, {
    "/debug_token": (auth) => (auth === "app1|secret" ? token(BOTH, ["11"]) : { status: 400, error: { code: 100, message: "No" } }),
    "/app": { id: "app1" },
    ...waba("11"),
  });
  assert.equal((await find({ appSecret: "secret" })).accounts.length, 1);
  assert.ok(calls.filter((c) => c.path !== "/debug_token").every((c) => c.auth === TOKEN));
});

test("an expired token is reported, and no error carries the token", async (t) => {
  mockMeta(t, { "/debug_token": { status: 401, error: { code: 190, message: "Expired" } } });
  await assert.rejects(find(), (error) => {
    assert.match(error.message, /no longer accepts/);
    assert.ok(!JSON.stringify({ ...error, message: error.message }).includes(TOKEN));
    return true;
  });
  mockMeta(t, { "/debug_token": { data: { is_valid: false } } });
  assert.match((await find()).problem, /no longer accepts/);
});

test("Meta being down is not mistaken for a missing account", async (t) => {
  mockMeta(t, { "/debug_token": token(BOTH, ["11"]), "/11": { status: 500, error: { code: 2, message: "Down" } } });
  await assert.rejects(find(), /Meta has a problem/);
});

test("the platform's token never lists accounts to a business; its own token does", async (t) => {
  const slug = `token-accounts-${Math.random().toString(36).slice(2, 8)}`;
  const organization = await prisma.organization.create({ data: { name: "Lookup", slug, accountType: "managed" } });
  const before = env.meta.accessToken;
  t.after(async () => {
    env.meta.accessToken = before;
    await prisma.organization.delete({ where: { id: organization.id } });
  });
  env.meta.accessToken = "EAAG-platform";
  const calls = mockMeta(t, { "/debug_token": token(BOTH, ["11"]), ...waba("11") });

  await assert.rejects(listMetaAccounts({ organizationId: organization.id }), /look after this connection/);
  assert.equal(calls.length, 0);

  await updateCredentialSettings({ organizationId: organization.id, data: { meta: { accessToken: TOKEN } } });
  const own = await listMetaAccounts({ organizationId: organization.id });
  assert.equal(own.accounts[0].phoneNumbers[0].phoneNumberId, "p11");
  assert.ok(calls.every((call) => call.auth === TOKEN));
});
