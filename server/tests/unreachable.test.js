import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";

const { prisma } = await import("../src/db/prisma.js");
const { callGraphApi } = await import("../src/services/whatsapp/meta-client.js");
const { listAssignedAccounts } = await import("../src/services/instagram/api.js");
const { requestJson } = await import("../src/services/integrations/adapters/http.js");
const { connectMetaNumber, verifyPhoneNumber } = await import("../src/services/whatsapp/accounts.js");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
after(() => prisma.$disconnect());

const slow = async () => {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
};
const offline = async () => {
  throw new TypeError("fetch failed");
};
const TECHNICAL = /aborted|fetch failed|operation|undefined|Graph API/i;

test("no outside service shows a technical error when it is slow or cannot be reached", async () => {
  const calls = {
    Meta: () => callGraphApi("/1", { accessToken: "t", fetchImpl: (...args) => globalThis.fetch(...args) }),
    Instagram: () => listAssignedAccounts("t"),
    "the connected service": () => requestJson("https://shop.example.test/orders"),
  };
  for (const [name, call] of Object.entries(calls)) {
    for (const [broken, words] of [[slow, "took too long"], [offline, "could not reach"]]) {
      globalThis.fetch = broken;
      const error = await call().then(() => null, (caught) => caught);
      assert.equal(error?.statusCode, 502, name);
      assert.match(error.message, new RegExp(words));
      assert.match(error.message, new RegExp(name, "i"));
      assert.doesNotMatch(error.message, TECHNICAL);
      assert.equal(error.details.status, undefined, "an answer that never came is not a refusal");
    }
  }
});

test("Meta's usual refusals say what to do", async () => {
  const say = async (status, error) =>
    callGraphApi("/1", { accessToken: "t", fetchImpl: async () => Response.json({ error }, { status }) }).then(() => null, (caught) => caught);
  assert.match((await say(400, { code: 190, message: "Session has expired" })).message, /Make a new one/);
  assert.match((await say(400, { code: 100, error_subcode: 33, message: "Unsupported get request" })).message, /did not find that ID/);
  assert.match((await say(403, { code: 200, message: "Permissions error" })).message, /missing a permission/);
  assert.match((await say(500, { code: 2, message: "Service temporarily unavailable" })).message, /problem right now/);
  // Anything else keeps Meta's words, and the code other parts read.
  const other = await say(400, { code: 131047, message: "Re-engagement message" });
  assert.equal(other.message, "Re-engagement message");
  assert.equal(other.details.error.code, 131047);
});

test("a slow moment at Meta does not mark a good number as flagged", async (t) => {
  const organization = await prisma.organization.create({
    data: { name: "Slow", slug: `slow-${Math.random().toString(36).slice(2, 9)}`, accountType: "byok" },
  });
  t.after(() => prisma.organization.delete({ where: { id: organization.id } }));
  const phoneNumberId = String(Date.now());
  globalThis.fetch = async (url) =>
    Response.json(String(url).includes("/waba") ? { id: "waba", name: "W" } : { id: phoneNumberId, display_phone_number: "+1 555 000 1111", verified_name: "S", status: "CONNECTED" });
  await connectMetaNumber({ organizationId: organization.id, accessToken: "token", wabaId: "waba", phoneNumberId });
  const number = () => prisma.whatsAppPhoneNumber.findUnique({ where: { phoneNumberId } });
  const { id } = await number();
  const verify = () => verifyPhoneNumber({ organizationId: organization.id, id });

  globalThis.fetch = slow;
  const result = await verify();
  assert.equal(result.ok, false);
  assert.match(result.error, /took too long/);
  assert.equal((await number()).status, "CONNECTED");

  globalThis.fetch = async () => Response.json({ error: { code: 190, message: "expired" } }, { status: 401 });
  await verify();
  assert.equal((await number()).status, "FLAGGED");
});

test("when a send gets no answer, nobody is told to simply try again", async () => {
  const send = (fetchImpl) =>
    callGraphApi("/1/messages", { method: "POST", accessToken: "t", body: {}, fetchImpl }).then(() => null, (caught) => caught);
  assert.match((await send(slow)).message, /may still have worked, so check before/);
  assert.match((await send(offline)).message, /may still have worked/);
  // It never left us, so trying again is safe.
  const unknownHost = async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  };
  assert.match((await send(unknownHost)).message, /could not reach Meta\. Try again/);
});
