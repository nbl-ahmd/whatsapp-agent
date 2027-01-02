import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { createToken } from "../src/lib/tokens.js";
import { AI_FAILED, setConversationMode, setConversationStatus } from "../src/services/conversations/service.js";
import { handOffFailedEvent } from "../src/services/workers/index.js";

/** Giving back the chats that a person has only because the AI broke. */

const run = Math.random().toString(36).slice(2, 8);
let server;

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
});

after(async () => {
  server.close();
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `failed-${run}` } } });
  await prisma.$disconnect();
});

async function business(name, role = "OWNER") {
  const { id: organizationId } = await prisma.organization.create({ data: { name, slug: `failed-${run}-${name}` } });
  const user = await prisma.user.create({
    data: { organizationId, email: `${name}-${run}@example.test`, role, passwordHash: "x" },
  });
  const token = createToken({ userId: user.id, organizationId, role, sessionVersion: user.sessionVersion });
  let people = 0;
  const chat = async (variables) => {
    people += 1;
    const contact = await prisma.contact.create({ data: { organizationId, waId: `${name}${run}${people}` } });
    const { id } = await prisma.conversation.create({ data: { organizationId, contactId: contact.id, variables } });
    return { organizationId, conversationId: id };
  };
  const call = async (method, path) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/conversations${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: response.status, body: (await response.json()).data };
  };
  return { organizationId, userId: user.id, chat, call };
}

const read = ({ conversationId }) => prisma.conversation.findUnique({ where: { id: conversationId } });
const fail = (chat) => setConversationMode({ ...chat, mode: "human", reason: AI_FAILED });

test("only chats the AI dropped go back, and everything else on them is kept", async () => {
  const { userId, organizationId, chat, call } = await business("mine");
  const other = await business("other");

  const dropped = await chat({ city: "Kochi" });
  await fail(dropped);
  const retriesRanOut = await chat();
  await handOffFailedEvent({ ...retriesRanOut, type: "MESSAGE_RECEIVED" }, new Error("down"));

  const wantsPerson = await chat();
  await setConversationMode({ ...wantsPerson, mode: "human", reason: "Wants the owner" });
  const takenOver = await chat();
  await fail(takenOver);
  await setConversationMode({ ...takenOver, mode: "human", userId });
  const closed = await chat();
  await fail(closed);
  await setConversationStatus({ ...closed, status: "closed" });
  const theirs = await other.chat();
  await fail(theirs);

  assert.deepEqual((await call("GET", "/ai-failed")).body, { total: 2 });
  assert.deepEqual((await call("POST", "/ai-failed/return")).body, { returned: 2 });

  const back = await read(dropped);
  assert.equal(back.mode, "ai");
  assert.deepEqual(back.variables, { city: "Kochi" });
  assert.equal((await read(retriesRanOut)).mode, "ai");
  assert.equal((await read(wantsPerson)).mode, "human");
  assert.equal((await read(wantsPerson)).variables.handoff.reason, "Wants the owner");
  assert.equal((await read(takenOver)).mode, "human");
  assert.equal((await read(closed)).mode, "paused");
  assert.equal((await read(theirs)).mode, "human");

  const log = await prisma.auditLog.findMany({ where: { organizationId, action: "conversation.returned_to_ai" } });
  assert.deepEqual(log.map((entry) => [entry.userId, entry.metadata.count]), [[userId, 2]]);

  assert.deepEqual((await call("GET", "/ai-failed")).body, { total: 0 });
  assert.deepEqual((await call("POST", "/ai-failed/return")).body, { returned: 0 });
});

test("a team member without admin rights cannot return them all at once", async () => {
  const { chat, call } = await business("staff", "AGENT");
  const dropped = await chat();
  await fail(dropped);
  assert.equal((await call("POST", "/ai-failed/return")).status, 403);
  assert.equal((await read(dropped)).mode, "human");
});

test("signed out, nothing is shown or changed", async () => {
  const at = `http://127.0.0.1:${server.address().port}/api/conversations/ai-failed`;
  assert.equal((await fetch(at)).status, 401);
  assert.equal((await fetch(`${at}/return`, { method: "POST" })).status, 401);
});
