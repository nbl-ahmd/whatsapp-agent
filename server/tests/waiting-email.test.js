import test, { after } from "node:test";
import assert from "node:assert/strict";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { createApp } from "../src/app.js";
import { QUEUE_TOPIC } from "../src/lib/constants.js";
import { createPostgresDriver, QueueService } from "../src/lib/queue.js";
import { registerOrganization } from "../src/services/auth/service.js";
import { setConversationMode, setConversationStatus } from "../src/services/conversations/service.js";
import { emailAboutWaiting } from "../src/services/conversations/waitingEmail.js";
import { sendTextMessage, sendToConversation } from "../src/services/messages/outbound.js";
import { replyToConversation } from "../src/services/messages/reply.js";
import { getOrganization, updateOrganization } from "../src/services/organizations/service.js";

/** One email to the team about a chat the AI handed over and nobody answered. */

process.env.ENCRYPTION_KEY ??= "test-encryption-key";

after(() => prisma.$disconnect());

const SECRET = "my card number is 4111";

/** Pretend Resend is set up, and collect what it would send. */
function mailbox(t, { failures = 0 } = {}) {
  const attempts = [];
  const before = { ...env.email };
  Object.assign(env.email, { resendApiKey: "test-key", from: "App <app@example.test>" });
  t.after(() => Object.assign(env.email, before));
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://api.resend.com/emails");
    attempts.push({ ...JSON.parse(options.body), key: options.headers["idempotency-key"] });
    return attempts.length <= failures ? Response.json({ message: "busy" }, { status: 500 }) : Response.json({ id: "mail" });
  });
  return attempts;
}

async function setup(t) {
  const suffix = Math.random().toString(36).slice(2, 10);
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Waiting Org", slug: `waiting-${suffix}`, plan: "unlimited", settings: { waitingEmails: true } },
  });
  t.after(() => prisma.organization.deleteMany({ where: { id: organizationId } }));
  const person = (label, isActive = true) =>
    prisma.user.create({ data: { organizationId, email: `${label}-${suffix}@example.test`, passwordHash: "x", isActive } });
  const [owner, agent] = [await person("owner"), await person("agent"), await person("left", false)];

  const waba = await prisma.whatsAppAccount.create({ data: { organizationId, name: "A" } });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: waba.id,
      phoneNumberId: `wait-${suffix}`,
      displayPhoneNumber: "+15550100",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  const contact = await prisma.contact.create({ data: { organizationId, waId: `1555${suffix}`, name: "Asha\nNair" } });
  const conversation = await prisma.conversation.create({
    data: {
      organizationId,
      contactId: contact.id,
      phoneNumberId: number.id,
      lastMessageAt: new Date(),
      lastMessagePreview: SECRET,
    },
  });
  const chat = { organizationId, conversationId: conversation.id };
  await prisma.message.create({
    data: { ...chat, contactId: contact.id, phoneNumberId: number.id, direction: "inbound", type: "text", text: SECRET },
  });

  const handOff = (reason = "Wants the owner") => setConversationMode({ ...chat, mode: "human", reason });
  const jobs = () =>
    prisma.job.findMany({ where: { organizationId, topic: QUEUE_TOPIC.WAITING_EMAIL }, orderBy: { createdAt: "asc" } });
  /** What the queue does once the few minutes are over. */
  const later = async () => {
    for (const job of await jobs()) await emailAboutWaiting(job.payload);
  };
  return { ...chat, chat, owner, agent, number, contact, conversation, handOff, jobs, later };
}

test("the active team gets one email with the name, the reason and a link, and no message", async (t) => {
  const { conversationId, owner, agent, handOff, jobs, later } = await setup(t);
  const sent = mailbox(t);
  await handOff();
  const [job] = await jobs();
  const wait = job.runAt - Date.parse(job.payload.at);
  assert.equal(wait, 5 * 60_000);
  assert.equal(sent.length, 0);

  await later();
  assert.equal(sent.length, 1);
  assert.deepEqual([...sent[0].to].sort(), [owner.email, agent.email].sort());
  assert.equal(sent[0].subject, "Asha Nair is waiting for a reply");
  assert.match(sent[0].text, /Reason: Wants the owner/);
  assert.ok(sent[0].text.includes(`/inbox?chat=${conversationId}`));
  assert.ok(!JSON.stringify(sent[0]).includes(SECRET));
});

test("the same hand-off never sends twice, even when it is asked for again or retried", async (t) => {
  const { organizationId, handOff, jobs } = await setup(t);
  const attempts = mailbox(t, { failures: 1 });
  await handOff();
  await handOff("Asked again");
  assert.equal((await jobs()).length, 1);

  // Through the real queue. Other test files share the table, so only this job is due.
  const driver = createPostgresDriver({ topics: [QUEUE_TOPIC.WAITING_EMAIL] });
  new QueueService(driver).register(QUEUE_TOPIC.WAITING_EMAIL, emailAboutWaiting);
  const due = () => prisma.job.updateMany({ where: { organizationId, status: "pending" }, data: { runAt: new Date(0) } });
  await driver.drain();
  assert.equal(attempts.length, 0); // not due yet
  for (let round = 0; round < 3; round += 1) {
    await due();
    await driver.drain();
  }
  assert.equal((await jobs())[0].status, "done");
  // One refused attempt and one that worked, with the key that makes them one email.
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0].key);
  assert.equal(attempts[0].key, attempts[1].key);
  assert.match(attempts[1].text, /Reason: Asked again/);
});

test("a new hand-off after the AI had the chat back sends its own email", async (t) => {
  const { chat, handOff, later } = await setup(t);
  const sent = mailbox(t);
  await handOff("First");
  await setConversationMode({ ...chat, mode: "ai" });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await handOff("Second");
  await later();
  assert.deepEqual(sent.map((mail) => /Reason: (\w+)/.exec(mail.text)[1]), ["Second"]);
});

test("no email once a person replied, took over, closed the chat or gave it back to the AI", async (t) => {
  const cases = {
    reply: ({ chat, owner }) => replyToConversation({ ...chat, userId: owner.id, text: "Hello!" }),
    // Leaves the hand-off note in place, so the message itself must count.
    "whatsapp page": ({ organizationId, number, contact }) =>
      sendTextMessage({ organizationId, phoneNumberId: number.phoneNumberId, to: contact.waId, text: "Hello!" }),
    "take over": ({ chat, owner }) => setConversationMode({ ...chat, mode: "human", userId: owner.id }),
    close: ({ chat }) => setConversationStatus({ ...chat, status: "closed" }),
    "back to AI": ({ chat, owner }) => setConversationMode({ ...chat, mode: "ai", userId: owner.id }),
  };
  const sent = mailbox(t);
  for (const [name, act] of Object.entries(cases)) {
    const world = await setup(t);
    await world.handOff();
    await act(world);
    assert.equal((await world.jobs()).length, 1, name);
    await world.later();
    assert.equal(sent.length, 0, name);
  }
});

test("our own automatic message, or a reply that failed, does not count as an answer", async (t) => {
  const { chat, organizationId, contact, conversation, handOff, later } = await setup(t);
  const sent = mailbox(t);
  await handOff("Medical question");
  await sendToConversation({ organizationId, conversation, contact, text: "Please ask a doctor.", idempotencyKey: `ai:${conversation.id}` });
  await prisma.message.create({ data: { ...chat, contactId: contact.id, direction: "outbound", type: "text", status: "failed" } });
  await later();
  assert.equal(sent.length, 1);
});

test("one business never gets, or causes, an email about another's chat", async (t) => {
  const [one, two] = [await setup(t), await setup(t)];
  const sent = mailbox(t);
  await one.handOff();
  const [{ payload }] = await one.jobs();
  await emailAboutWaiting({ ...payload, organizationId: two.organizationId });
  assert.equal(sent.length, 0);
  await one.later();
  assert.equal(sent.length, 1);
  assert.ok(![two.owner.email, two.agent.email].some((email) => sent[0].to.includes(email)));
});

test("switched off means no email, and other settings do not switch it back on", async (t) => {
  const { organizationId, handOff, later } = await setup(t);
  const sent = mailbox(t);
  await handOff();
  await updateOrganization({ organizationId, data: { waitingEmails: false } });
  await updateOrganization({ organizationId, data: { timezone: "Asia/Dubai" } });
  assert.deepEqual((await getOrganization({ organizationId })).settings, { waitingEmails: false, timezone: "Asia/Dubai" });
  await later();
  assert.equal(sent.length, 0);

  await updateOrganization({ organizationId, data: { waitingEmails: true } });
  await later();
  assert.equal(sent.length, 1);
});

test("a business that never touched the switch gets no email", async (t) => {
  const { organizationId, handOff, later } = await setup(t);
  await prisma.organization.update({ where: { id: organizationId }, data: { settings: {} } });
  const sent = mailbox(t);
  await handOff();
  await later();
  assert.equal(sent.length, 0);
});

test("nothing is sent without an email service, or about a hand-off from long ago", async (t) => {
  const { conversationId, handOff, jobs, later } = await setup(t);
  const sent = mailbox(t);
  await handOff();
  const before = env.isProduction;
  t.after(() => Object.assign(env, { isProduction: before }));
  Object.assign(env, { isProduction: true });
  Object.assign(env.email, { resendApiKey: "" });
  await later(); // would throw if it tried
  Object.assign(env.email, { resendApiKey: "test-key" });

  const [{ payload }] = await jobs();
  const at = new Date(Date.now() - 21 * 60 * 60_000).toISOString();
  await prisma.conversation.update({ where: { id: conversationId }, data: { variables: { handoff: { reason: "Old", at } } } });
  await emailAboutWaiting({ ...payload, at });
  assert.equal(sent.length, 0);
});

test("the switch is changed through the API by admins only", async (t) => {
  const label = Math.random().toString(36).slice(2, 10);
  const { token, organization, user } = await registerOrganization({
    organizationName: `Switch ${label}`,
    name: "Owner",
    email: `switch-${label}@example.test`,
    password: "first-password",
  });
  t.after(() => prisma.organization.deleteMany({ where: { id: organization.id } }));
  const server = createApp().listen(0);
  t.after(() => server.close());
  const call = async (body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/organizations`, {
      method: body ? "PATCH" : "GET",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: (await response.json()).data };
  };

  assert.equal((await call()).data.emailEnabled, true);
  assert.equal((await call({ waitingEmails: false })).data.organization.settings.waitingEmails, false);
  assert.equal((await call({ waitingEmails: "maybe" })).status, 400);
  await prisma.user.update({ where: { id: user.id }, data: { role: "AGENT" } });
  assert.equal((await call({ waitingEmails: true })).status, 403);
  assert.equal((await call()).data.organization.settings.waitingEmails, false);
});
