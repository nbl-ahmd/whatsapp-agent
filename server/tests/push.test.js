import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { generateRequestDetails } from "web-push";
import { prisma } from "../src/db/prisma.js";
import { createApp } from "../src/app.js";
import { QUEUE_TOPIC } from "../src/lib/constants.js";
import { changePassword, registerOrganization } from "../src/services/auth/service.js";
import { setConversationMode } from "../src/services/conversations/service.js";
import { addDevice, pushAboutChat, removeDevice, sendTestNotification, transport } from "../src/services/push/index.js";
import { processInboundEvent } from "../src/services/workers/index.js";

/** Notifications on people's phones about chats that need them. */

process.env.ENCRYPTION_KEY ??= "test-encryption-key";

after(() => prisma.$disconnect());

function device(host = "fcm.googleapis.com") {
  const pair = createECDH("prime256v1");
  return {
    endpoint: `https://${host}/send/${randomBytes(12).toString("hex")}`,
    keys: { p256dh: pair.generateKeys("base64url"), auth: randomBytes(16).toString("base64url") },
  };
}

/** Stands in for Google and Apple. `gone` addresses answer as an uninstalled app does. */
function phones(t, { gone = [] } = {}) {
  const got = [];
  t.mock.method(transport, "send", async (subscription, body, options) => {
    // The real library still has to accept the keys and encrypt the message.
    await generateRequestDetails(subscription, body, options);
    if (gone.includes(subscription.endpoint)) throw Object.assign(new Error("gone"), { statusCode: 410 });
    got.push({ endpoint: subscription.endpoint, ...JSON.parse(body) });
  });
  return got;
}

async function setup(t) {
  const suffix = Math.random().toString(36).slice(2, 10);
  const { id: organizationId } = await prisma.organization.create({ data: { name: "Push Org", slug: `push-${suffix}`, plan: "unlimited" } });
  t.after(() => prisma.organization.deleteMany({ where: { id: organizationId } }));
  const person = async (label, isActive = true) => {
    const user = await prisma.user.create({ data: { organizationId, email: `${label}-${suffix}@example.test`, passwordHash: "x", isActive } });
    const phone = device();
    await addDevice({ userId: user.id, subscription: phone });
    return { id: user.id, endpoint: phone.endpoint };
  };
  const contact = await prisma.contact.create({ data: { organizationId, waId: `1555${suffix}`, name: "Asha" } });
  const { id: conversationId } = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, lastMessageAt: new Date(), lastMessagePreview: "my secret" },
  });
  const chat = { organizationId, conversationId };
  /** Run what was queued, as the worker does. */
  const run = async () => {
    const jobs = await prisma.job.findMany({ where: { organizationId, topic: QUEUE_TOPIC.PUSH_SEND, status: "pending" } });
    for (const job of jobs) {
      await pushAboutChat(job.payload);
      await prisma.job.update({ where: { id: job.id }, data: { status: "done" } });
    }
    return jobs.length;
  };
  return { ...chat, contactId: contact.id, person, run, handOff: () => setConversationMode({ ...chat, mode: "human", reason: "Wants a refund" }) };
}

test("a hand-over reaches the active team of that business only, without the message", async (t) => {
  const one = await setup(t);
  const two = await setup(t);
  const [owner, agent] = [await one.person("owner"), await one.person("agent")];
  await one.person("left", false);
  await two.person("stranger");
  const got = phones(t);
  await one.handOff();
  await one.handOff(); // the same wait, so no second alert
  assert.equal(await one.run(), 1);
  assert.deepEqual(got.map(({ endpoint }) => endpoint).sort(), [owner.endpoint, agent.endpoint].sort());
  assert.deepEqual({ ...got[0], endpoint: null }, {
    endpoint: null, title: "Asha needs you", body: "Wants a refund", url: `/inbox?chat=${one.conversationId}`, tag: one.conversationId,
  });
  assert.ok(!JSON.stringify(got).includes("secret"));
});

test("nothing is sent once somebody has the chat, or the AI has it back", async (t) => {
  const { person, handOff, run, ...chat } = await setup(t);
  const owner = await person("owner");
  const got = phones(t);
  await handOff();
  await setConversationMode({ organizationId: chat.organizationId, conversationId: chat.conversationId, mode: "human", userId: owner.id });
  await run();
  await setConversationMode({ organizationId: chat.organizationId, conversationId: chat.conversationId, mode: "ai", userId: owner.id });
  await handOff();
  await setConversationMode({ organizationId: chat.organizationId, conversationId: chat.conversationId, mode: "ai", userId: owner.id });
  await run();
  assert.equal(got.length, 0);
});

test("a later hand-over tells everyone, not only who had the chat before", async (t) => {
  const { person, handOff, run, organizationId, conversationId } = await setup(t);
  const [owner, agent] = [await person("owner"), await person("agent")];
  const got = phones(t);
  await setConversationMode({ organizationId, conversationId, mode: "human", userId: owner.id });
  await setConversationMode({ organizationId, conversationId, mode: "ai", userId: owner.id });
  await handOff();
  await run();
  assert.deepEqual(got.map(({ endpoint }) => endpoint).sort(), [owner.endpoint, agent.endpoint].sort());
});

test("a new message goes to whoever has the chat, once, and to nobody while the AI answers", async (t) => {
  const { person, run, organizationId, conversationId, contactId } = await setup(t);
  const owner = await person("owner");
  await person("agent");
  const got = phones(t);
  const receive = (messageId) =>
    processInboundEvent({ type: "MESSAGE_RECEIVED", organizationId, conversationId, contactId, messageId, text: "hello" });
  await prisma.conversation.update({ where: { id: conversationId }, data: { mode: "ai" } });
  await receive("m0");
  assert.equal(await run(), 0);

  await setConversationMode({ organizationId, conversationId, mode: "human", userId: owner.id });
  await receive("m1");
  await receive("m1"); // tried again by the queue
  assert.equal(await run(), 1);
  assert.deepEqual(got.map(({ endpoint, title, body }) => [endpoint, title, body]), [[owner.endpoint, "Asha", "Sent a new message"]]);

  await processInboundEvent({ type: "FLOW_COMPLETED", organizationId, conversationId, contactId, messageId: "m2", flowResponse: { data: {} } });
  assert.equal(await run(), 1);
});

test("an uninstalled app is forgotten and the others still hear", async (t) => {
  const { person, handOff, run } = await setup(t);
  const [old, current] = [await person("old"), await person("current")];
  const got = phones(t, { gone: [old.endpoint] });
  await handOff();
  await run();
  assert.deepEqual(got.map(({ endpoint }) => endpoint), [current.endpoint]);
  assert.equal(await prisma.pushDevice.count({ where: { userId: old.id } }), 0);
});

test("only real push services are accepted", async (t) => {
  const { person } = await setup(t);
  const { id: userId } = await person("owner");
  const good = device();
  for (const endpoint of [
    "http://fcm.googleapis.com/x",
    "https://localhost/x",
    "https://169.254.169.254/latest",
    "https://fcm.googleapis.com.evil.test/x",
    "https://evilpush.apple.com.test/x",
    "https://fcm.googleapis.com:8443/x",
    "https://user@fcm.googleapis.com/x",
    "nonsense",
  ]) {
    await assert.rejects(addDevice({ userId, subscription: { ...good, endpoint } }), /not supported/, endpoint);
  }
  await assert.rejects(addDevice({ userId, subscription: { ...good, keys: { p256dh: "short", auth: "x" } } }), /incomplete/);
  for (const host of ["web.push.apple.com", "updates.push.services.mozilla.com", "wns2-by3p.notify.windows.com"]) {
    await addDevice({ userId, subscription: device(host) });
  }
  assert.equal(await prisma.pushDevice.count({ where: { userId } }), 4);
});

test("a shared phone follows whoever signed in last", async (t) => {
  const { person } = await setup(t);
  const [first, second] = [await person("first"), await person("second")];
  const got = phones(t);
  const shared = device();
  await addDevice({ userId: first.id, subscription: shared });
  await addDevice({ userId: second.id, subscription: shared });
  assert.equal(await removeDevice({ userId: first.id, endpoint: shared.endpoint }), false);
  await sendTestNotification({ userId: first.id });
  assert.ok(!got.some(({ endpoint }) => endpoint === shared.endpoint));
  assert.equal(await removeDevice({ userId: second.id, endpoint: shared.endpoint }), true);
});

test("a person can add, test and remove a device through the API", async (t) => {
  const label = Math.random().toString(36).slice(2, 10);
  const { token, user, organization } = await registerOrganization({
    organizationName: `Push ${label}`, name: "Owner", email: `push-${label}@example.test`, password: "first-password",
  });
  t.after(() => prisma.organization.deleteMany({ where: { id: organization.id } }));
  const got = phones(t);
  const server = createApp().listen(0);
  t.after(() => server.close());
  const call = async (path, body, auth = `Bearer ${token}`) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/push${path}`, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", authorization: auth },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: (await response.json()).data };
  };
  assert.equal((await call("/key", null, "Bearer nope")).status, 401);
  assert.equal(Buffer.from((await call("/key")).data.publicKey, "base64url").length, 65);
  const phone = device();
  assert.equal((await call("/devices", { ...phone, endpoint: "https://example.test/x" })).status, 400);
  assert.equal((await call("/devices", phone)).status, 200);
  assert.equal((await call("/test", {})).data.delivered, 1);
  assert.equal(got[0].title, "Notifications are on");
  assert.equal((await call("/devices/remove", { endpoint: phone.endpoint })).data.removed, true);
  assert.equal((await call("/test", {})).data.delivered, 0);

  // A new password signs out every device, so none of them may go on hearing about chats.
  await call("/devices", phone);
  await changePassword({ userId: user.id, organizationId: organization.id, currentPassword: "first-password", newPassword: "second-password" });
  assert.equal(await prisma.pushDevice.count({ where: { userId: user.id } }), 0);
});
