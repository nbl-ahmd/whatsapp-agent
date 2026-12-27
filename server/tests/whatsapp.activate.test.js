import test, { after } from "node:test";
import assert from "node:assert/strict";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { activatePhoneNumber, createAccount, verifyPhoneNumber } from "../src/services/whatsapp/accounts.js";
import { runWhatsAppDiagnostics } from "../src/services/whatsapp/diagnostics.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";
const suffix = Math.random().toString(36).slice(2, 8);
const PIN = "482913";

after(async () => {
  await prisma.$disconnect();
});

async function setup(t, tag, { registerFails = false, answerLost = false } = {}) {
  const organization = await prisma.organization.create({
    data: { name: "Activate Org", slug: `wa-act-${tag}-${suffix}` },
  });
  t.after(() => prisma.organization.delete({ where: { id: organization.id } }));
  const number = await createAccount({
    organizationId: organization.id,
    name: tag,
    phoneNumberId: `PN_${tag}_${suffix}`,
    displayPhoneNumber: "+1 555 000 7777",
    accessToken: "EAAG-test",
  });

  const calls = [];
  let status = "PENDING";
  const original = globalThis.fetch;
  t.after(() => (globalThis.fetch = original));
  globalThis.fetch = async (input, init) => {
    const path = new URL(input).pathname;
    const reply = (body, code = 200) =>
      new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
    if (path.endsWith("/register")) {
      calls.push({ path, body: JSON.parse(init.body) });
      if (registerFails) return reply({ error: { message: "PIN mismatch" } }, 400);
      status = "CONNECTED";
      if (answerLost) throw new Error("The operation was aborted due to timeout");
      return reply({ success: true });
    }
    return reply({ id: number.phoneNumberId, display_phone_number: "+1 555 000 7777", status });
  };
  return { organizationId: organization.id, number, calls };
}

test("activating registers the number at Meta and never records the PIN", async (t) => {
  const { organizationId, number, calls } = await setup(t, "OK");

  const pending = await verifyPhoneNumber({ organizationId, id: number.id });
  assert.equal(pending.number.status, "PENDING");
  const report = await runWhatsAppDiagnostics({ organizationId, phoneNumberId: number.id, callbackUrl: "https://x.test" });
  assert.equal(report.checks.find((entry) => entry.id === "phone-number").status, "error");

  const result = await activatePhoneNumber({ organizationId, id: number.id, pin: PIN });
  assert.equal(result.status, "CONNECTED");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].path.endsWith(`/${number.phoneNumberId}/register`));
  assert.deepEqual(calls[0].body, { messaging_product: "whatsapp", pin: PIN });

  const audits = await prisma.auditLog.findMany({ where: { organizationId } });
  assert.ok(audits.some((row) => row.action === "whatsapp.number.activated"));
  assert.ok(!JSON.stringify(audits).includes(PIN));
});

test("a refusal from Meta is shown and the number stays pending", async (t) => {
  const { organizationId, number } = await setup(t, "NO", { registerFails: true });
  await assert.rejects(activatePhoneNumber({ organizationId, id: number.id, pin: PIN }), /PIN mismatch/);
  const row = await prisma.whatsAppPhoneNumber.findUnique({ where: { id: number.id } });
  assert.equal(row.status, "PENDING");
});

test("bad PINs, other tenants and blocked numbers never reach Meta", async (t) => {
  const { organizationId, number, calls } = await setup(t, "GUARD");
  for (const pin of [undefined, 482913, "12345", "abcdef"]) {
    await assert.rejects(activatePhoneNumber({ organizationId, id: number.id, pin }), /6-digit/);
  }
  await assert.rejects(activatePhoneNumber({ organizationId: "someone-else", id: number.id, pin: PIN }), /not found/);
  env.meta.blockedNumbers = "15550007777";
  t.after(() => (env.meta.blockedNumbers = ""));
  await assert.rejects(activatePhoneNumber({ organizationId, id: number.id, pin: PIN }), /blocked/);
  assert.equal(calls.length, 0);
});

test("a lost answer counts as success when Meta shows the number as connected", async (t) => {
  const { organizationId, number } = await setup(t, "LOST", { answerLost: true });
  const result = await activatePhoneNumber({ organizationId, id: number.id, pin: PIN });
  assert.equal(result.status, "CONNECTED");
});
