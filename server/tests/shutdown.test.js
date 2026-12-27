import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { createPostgresDriver, QueueService } from "../src/lib/queue.js";
import { listConversations } from "../src/services/conversations/service.js";
import { handOffFailedEvent } from "../src/services/workers/index.js";

const id = Math.random().toString(36).slice(2, 8);
const topic = `stop-${id}`;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

after(async () => {
  await prisma.job.deleteMany({ where: { topic } });
  await prisma.organization.deleteMany({ where: { slug: { startsWith: topic } } });
  await prisma.$disconnect();
});

async function service(handler, options) {
  await prisma.job.deleteMany({ where: { topic } });
  const driver = createPostgresDriver({ topics: [topic] });
  const queue = new QueueService(driver).register(topic, handler, options);
  await queue.enqueue(topic, { n: 1 });
  await queue.enqueue(topic, { n: 2 });
  return { driver, queue };
}
const statuses = async () =>
  (await prisma.job.findMany({ where: { topic }, orderBy: { createdAt: "asc" } })).map((job) => [job.status, job.attempts]);

test("stopping finishes the running job and starts no other", async () => {
  const { driver, queue } = await service(() => pause(200));
  const draining = driver.drain();
  await pause(80);
  assert.deepEqual(await queue.stop({ timeoutMs: 3_000 }), { released: 0 });
  await draining;
  assert.deepEqual(await statuses(), [["done", 1], ["pending", 0]]);
});

test("a job that outlasts the deadline goes straight back in the queue", async () => {
  let finish;
  const { driver, queue } = await service(() => new Promise((resolve) => (finish = resolve)));
  const draining = driver.drain();
  while (!finish) await pause(10);
  assert.deepEqual(await queue.stop({ timeoutMs: 50 }), { released: 1 });
  assert.deepEqual(await statuses(), [["pending", 0], ["pending", 0]]);
  finish();
  await draining;
});

test("the last failure is reported once, including for a job that kills the process", async () => {
  const gaveUp = [];
  const { driver } = await service(
    async () => {
      throw new Error("boom");
    },
    { onFailed: (payload, error) => gaveUp.push([payload.n, error.message]) },
  );
  const [first, second] = await prisma.job.findMany({ where: { topic }, orderBy: { createdAt: "asc" } });
  await prisma.job.update({ where: { id: first.id }, data: { attempts: 2 } });
  await prisma.job.update({
    where: { id: second.id },
    data: { status: "running", attempts: 3, lockedAt: new Date(Date.now() - 10 * 60_000) },
  });
  await driver.drain();
  await driver.drain();
  assert.deepEqual((await statuses()).map(([status]) => status), ["failed", "failed"]);
  assert.deepEqual(gaveUp.map(([n]) => n).sort(), [1, 2]);
});

test("a message nobody could process goes to a person, in that business only", async () => {
  const [mine, other] = await Promise.all(
    ["a", "b"].map((name) => prisma.organization.create({ data: { name, slug: `${topic}-${name}` } })),
  );
  const contact = await prisma.contact.create({ data: { organizationId: mine.id, waId: `1555${Date.now()}` } });
  const chat = (days, mode) =>
    prisma.conversation.create({
      data: {
        organizationId: mine.id,
        contactId: contact.id,
        mode,
        lastMessageAt: new Date(Date.now() - days * 86_400_000),
      },
    });
  const failed = await chat(1, "ai");
  const mode = async () => (await prisma.conversation.findUnique({ where: { id: failed.id } })).mode;

  await handOffFailedEvent({ organizationId: other.id, conversationId: failed.id }, new Error("x"));
  assert.equal(await mode(), "ai");
  await handOffFailedEvent({ organizationId: mine.id, conversationId: failed.id }, new Error("x"));
  assert.equal(await mode(), "human");

  // The longest wait stays on the list however many newer chats there are.
  const oldest = await chat(30, "human");
  await chat(0, "ai");
  const listed = await listConversations({ organizationId: mine.id, take: 1 });
  assert.ok(listed.some((row) => row.id === oldest.id));
  assert.equal(new Set(listed.map((row) => row.id)).size, listed.length);
  assert.equal((await listConversations({ organizationId: other.id })).length, 0);
});
