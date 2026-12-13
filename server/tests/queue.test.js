import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { createPostgresDriver, QueueService } from "../src/lib/queue.js";
import { sendTextMessage } from "../src/services/messages/outbound.js";

const topic = `test-${Math.random().toString(36).slice(2, 8)}`;

after(async () => {
  await prisma.job.deleteMany({ where: { topic } });
  await prisma.$disconnect();
});

test("a job survives a restart, is enqueued once, and is retried after a failure", async () => {
  const first = new QueueService(createPostgresDriver({ topics: [topic] }));
  await first.enqueue(topic, { n: 1 }, { dedupeKey: `${topic}:1` });
  await first.enqueue(topic, { n: 1 }, { dedupeKey: `${topic}:1` });
  assert.equal(await prisma.job.count({ where: { topic } }), 1);

  // A new process picks the row up.
  const driver = createPostgresDriver({ topics: [topic] });
  const second = new QueueService(driver);
  let calls = 0;
  second.register(topic, async () => {
    calls += 1;
    if (calls === 1) throw new Error("boom");
  });

  await driver.drain();
  let job = await prisma.job.findFirst({ where: { topic } });
  assert.deepEqual([job.status, job.attempts, job.error], ["pending", 1, "boom"]);

  await prisma.job.update({ where: { id: job.id }, data: { runAt: new Date(0) } });
  await driver.drain();
  job = await prisma.job.findFirst({ where: { topic } });
  assert.deepEqual([job.status, job.attempts, calls], ["done", 2, 2]);
});

test("one idempotency key sends one message", async (t) => {
  const organization = await prisma.organization.create({
    data: { name: "Send Once", slug: topic },
  });
  t.after(() => prisma.organization.delete({ where: { id: organization.id } }));
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId: organization.id, name: "sim", status: "ACTIVE" },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId: organization.id,
      whatsappAccountId: account.id,
      phoneNumberId: `${topic}-pn`,
      displayPhoneNumber: "+15550100",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  const send = () =>
    sendTextMessage({
      organizationId: organization.id,
      phoneNumberId: number.phoneNumberId,
      to: "15550101",
      text: "once",
      idempotencyKey: "k1",
    });

  const first = await send();
  const second = await send();
  assert.equal(second.duplicate, true);
  assert.equal(second.message.id, first.message.id);

  // Concurrent callers: one sends, the other is refused or sees the result.
  await Promise.allSettled([
    sendTextMessage({ organizationId: organization.id, phoneNumberId: number.phoneNumberId, to: "15550101", text: "x", idempotencyKey: "k2" }),
    sendTextMessage({ organizationId: organization.id, phoneNumberId: number.phoneNumberId, to: "15550101", text: "x", idempotencyKey: "k2" }),
  ]);
  assert.equal(await prisma.message.count({ where: { organizationId: organization.id } }), 2);
});
