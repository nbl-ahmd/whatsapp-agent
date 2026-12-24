import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { login, registerOrganization } from "../src/services/auth/service.js";
import { requestPasswordReset, requestVerification } from "../src/services/auth/emailLinks.js";
import { deleteContactData, deleteOrganizationData, findContacts } from "../src/services/privacy/index.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";
const slug = `mail-${Math.random().toString(36).slice(2, 8)}`;
const organizations = [];

after(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: organizations } } });
  await prisma.$disconnect();
});

const server = createApp().listen(0);
after(() => server.close());
const realFetch = globalThis.fetch;

async function call(path, body, token) {
  const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

/** Pretend Resend is set up, and collect what it would send. */
function mailbox(t) {
  const sent = [];
  const before = { ...env.email };
  Object.assign(env.email, { resendApiKey: "test-key", from: "App <app@example.test>" });
  t.after(() => Object.assign(env.email, before));
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://api.resend.com/emails");
    sent.push(JSON.parse(options.body));
    return Response.json({ id: "mail" });
  });
  return sent;
}

async function until(check) {
  for (let i = 0; i < 100 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check(), "timed out");
}

async function account(sent, label) {
  const result = await registerOrganization({
    organizationName: `${slug} ${label}`,
    name: "Owner",
    email: `${slug}-${label}@example.test`,
    password: "first-password",
  });
  organizations.push(result.organization.id);
  await until(() => sent.length === 1);
  return result;
}

const tokenIn = (mail) => /#token=([\w-]+)/.exec(mail.text)[1];

test("a reset link works once, signs out old sessions, and proves the address", async (t) => {
  const sent = mailbox(t);
  const { user, token: session } = await account(sent, "reset");
  assert.equal((await call("/me", null, session)).body.data.user.needsEmailVerification, true);

  await requestPasswordReset({ email: user.email });
  const mail = sent.at(-1);
  assert.deepEqual(mail.to, [user.email]);
  const token = tokenIn(mail);
  const stored = await prisma.emailToken.findFirst({ where: { userId: user.id, purpose: "reset" } });
  assert.notEqual(stored.tokenHash, token);

  const weak = await call("/reset-password", { token, newPassword: "short" });
  assert.equal(weak.status, 400);
  assert.match(weak.body.error.message, /at least 8/);
  // The verification link is for something else.
  assert.equal((await call("/reset-password", { token: tokenIn(sent[0]), newPassword: "new-password" })).status, 400);

  const both = await Promise.all([1, 2].map(() => call("/reset-password", { token, newPassword: "new-password" })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  assert.equal((await call("/me", null, session)).status, 401);
  await assert.rejects(login({ email: user.email, password: "first-password" }), /incorrect/);
  const again = await login({ email: user.email, password: "new-password" });
  assert.equal(again.user.needsEmailVerification, false);
  assert.equal((await call("/me", null, again.token)).status, 200);
});

test("expired and unknown reset links are refused", async (t) => {
  const sent = mailbox(t);
  const { user } = await account(sent, "expired");
  await requestPasswordReset({ email: user.email });
  await prisma.emailToken.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  for (const token of [tokenIn(sent.at(-1)), "unknown", undefined, { not: "text" }]) {
    assert.equal((await call("/reset-password", { token, newPassword: "new-password" })).status, 400);
  }
  await login({ email: user.email, password: "first-password" });
});

test("asking for a reset does not reveal who has an account, and is limited", async (t) => {
  const sent = mailbox(t);
  const { user } = await account(sent, "quiet");
  const known = await call("/forgot-password", { email: user.email.toUpperCase() });
  const unknown = await call("/forgot-password", { email: `${slug}-nobody@example.test` });
  assert.deepEqual([known.status, known.body], [unknown.status, unknown.body]);
  await until(() => sent.length === 2);
  for (let i = 0; i < 4; i += 1) await requestPasswordReset({ email: user.email });
  assert.equal(sent.length, 4, "three reset emails an hour, plus the verification one");
});

test("verifying an address", async (t) => {
  const sent = mailbox(t);
  const { user, token: session } = await account(sent, "verify");
  const token = tokenIn(sent[0]);
  assert.equal((await call("/verify-email", { token })).status, 200);
  assert.equal((await call("/verify-email", { token })).status, 400);
  assert.equal((await call("/me", null, session)).body.data.user.needsEmailVerification, false);
  assert.deepEqual(await requestVerification({ userId: user.id }), { alreadyVerified: true });
});

test("changing the password keeps this session and ends the others", async (t) => {
  const sent = mailbox(t);
  const { token: session } = await account(sent, "change");
  const wrong = { currentPassword: "not-this-one", newPassword: "second-password" };
  assert.equal((await call("/password", wrong, session)).status, 400);
  const { body } = await call(
    "/password",
    { currentPassword: "first-password", newPassword: "second-password" },
    session,
  );
  assert.equal((await call("/me", null, session)).status, 401);
  assert.equal((await call("/me", null, body.data.token)).status, 200);
});

test("deleting a contact, then a business, leaves nothing behind", async (t) => {
  const { organization } = await account(mailbox(t), "erase");
  const organizationId = organization.id;
  const whatsappAccount = await prisma.whatsAppAccount.create({ data: { organizationId, name: "sim" } });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: whatsappAccount.id,
      phoneNumberId: slug,
      displayPhoneNumber: "+15550100",
      providerMode: "simulator",
    },
  });
  const contact = await prisma.contact.create({
    data: { organizationId, waId: "15550177", name: "Asha" },
  });
  const other = await prisma.contact.create({ data: { organizationId, waId: "155501779" } });
  for (const { id: contactId, waId } of [contact, other]) {
    const conversation = await prisma.conversation.create({ data: { organizationId, contactId, phoneNumberId: number.id } });
    await prisma.message.create({
      data: { organizationId, contactId, conversationId: conversation.id, phoneNumberId: number.id, direction: "inbound", type: "text", text: "hi" },
    });
    await prisma.webhookEvent.create({ data: { organizationId, payload: { from: waId, text: "hi" } } });
    await prisma.job.create({ data: { organizationId, topic: "none", status: "done", payload: { contactId } } });
  }

  const [found] = await findContacts({ value: "+1 555-0177", organizationId });
  assert.equal(found.id, contact.id);
  await deleteContactData({ organizationId, contactId: contact.id });
  const where = { organizationId };
  const counts = () =>
    Promise.all(["contact", "conversation", "message", "webhookEvent", "job"].map((m) => prisma[m].count({ where })));
  assert.deepEqual(await counts(), [1, 1, 1, 1, 1], "only the other person is left");

  const users = await prisma.user.findMany({ where });
  await deleteOrganizationData({ organizationId });
  assert.deepEqual(await counts(), [0, 0, 0, 0, 0]);
  assert.equal(await prisma.auditLog.count({ where: { OR: [where, { userId: users[0].id }] } }), 0);
  assert.equal(await prisma.emailToken.count({ where: { userId: users[0].id } }), 0);
});
