import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import {
  createKnowledge,
  deleteKnowledge,
  knowledgeFor,
  listKnowledge,
  loadStarterKnowledge,
  renderKnowledge,
  scoreDoc,
  selectKnowledge,
  tokenize,
  updateKnowledge,
} from "../src/services/knowledge/index.js";
import { STARTER_DOCS } from "../src/services/knowledge/starter.js";

after(async () => {
  await prisma.$disconnect();
});

const doc = (over = {}) => ({
  title: "Doc",
  body: "",
  tags: [],
  channels: [],
  alwaysInclude: false,
  isActive: true,
  ...over,
});

async function orgFor(t) {
  const organization = await prisma.organization.create({
    data: { name: "KB Org", slug: `kb-${Math.random().toString(36).slice(2, 8)}` },
  });
  t.after(() => prisma.organization.delete({ where: { id: organization.id } }));
  return organization.id;
}

test("tokenize drops filler words and short tokens", () => {
  assert.deepEqual(tokenize("Hi, what is the PRICE of it?"), ["price"]);
});

test("title and tag matches outrank body matches", () => {
  const words = tokenize("pricing");
  const inTitle = scoreDoc(doc({ title: "Pricing", body: "x" }), words);
  const inBody = scoreDoc(doc({ title: "Other", body: "our pricing is custom" }), words);
  assert.ok(inTitle > inBody && inBody > 0);
  assert.equal(scoreDoc(doc({ title: "Other", body: "nothing" }), words), 0);
});

test("always-include docs are sent; others only when the customer's words match", () => {
  const docs = [
    doc({ title: "About us", body: "agency", alwaysInclude: true }),
    doc({ title: "Pricing", body: "tailored plans", tags: ["price"] }),
    doc({ title: "Features", body: "inbox and campaigns" }),
  ];
  const picked = selectKnowledge(docs, { channel: "instagram", query: "how much is the price" });
  assert.deepEqual(picked.map((d) => d.title), ["About us", "Pricing"]);
  const quiet = selectKnowledge(docs, { channel: "instagram", query: "hello there" });
  assert.deepEqual(quiet.map((d) => d.title), ["About us"]);
});

test("channel limits and inactive docs are respected", () => {
  const docs = [
    doc({ title: "IG only", body: "x", alwaysInclude: true, channels: ["instagram"] }),
    doc({ title: "Off", body: "x", alwaysInclude: true, isActive: false }),
  ];
  assert.equal(selectKnowledge(docs, { channel: "whatsapp", query: "" }).length, 0);
  assert.equal(selectKnowledge(docs, { channel: "instagram", query: "" }).length, 1);
});

test("the rendered block tells the model to stick to the knowledge", () => {
  assert.equal(renderKnowledge([]), "");
  const text = renderKnowledge([doc({ title: "About us", body: "We build bots." })]);
  assert.match(text, /## About us\nWe build bots\./);
  assert.match(text, /never invent prices/);
});

test("starter docs cover the agency basics and promise nothing about prices", () => {
  const titles = STARTER_DOCS.map((d) => d.title);
  for (const wanted of ["About us", "How to talk", "Pricing", "Rules and safety"]) {
    assert.ok(titles.includes(wanted), wanted);
  }
  const text = STARTER_DOCS.map((d) => d.body).join(" ");
  assert.doesNotMatch(text, /[$₹€]\s?\d/);
  assert.doesNotMatch(text, /alminapharmacy|domweave/i);
});

test("documents are validated, tenant-scoped and editable", async (t) => {
  const organizationId = await orgFor(t);
  const other = await orgFor(t);

  const created = await createKnowledge({
    organizationId,
    data: { title: "Hours", body: "Mon-Fri", tags: ["hours"], channels: ["instagram"] },
  });
  await assert.rejects(
    createKnowledge({ organizationId, data: { title: "Hours", body: "dup" } }),
    /already exists/,
  );
  await assert.rejects(
    createKnowledge({ organizationId, data: { title: "Bad", body: "x", channels: ["sms"] } }),
    /channels/,
  );
  await assert.rejects(createKnowledge({ organizationId, data: { title: "", body: "x" } }), /title/);

  const updated = await updateKnowledge({
    organizationId,
    docId: created.id,
    data: { alwaysInclude: true },
  });
  assert.equal(updated.alwaysInclude, true);
  assert.equal(updated.body, "Mon-Fri");

  await assert.rejects(
    updateKnowledge({ organizationId: other, docId: created.id, data: { body: "x" } }),
    /not found/,
  );
  assert.equal((await listKnowledge({ organizationId: other })).length, 0);

  assert.match(
    await knowledgeFor({ organizationId, channel: "instagram", query: "" }),
    /## Hours/,
  );
  assert.equal(await knowledgeFor({ organizationId, channel: "whatsapp", query: "" }), "");

  await deleteKnowledge({ organizationId, docId: created.id });
  assert.equal((await listKnowledge({ organizationId })).length, 0);
});

test("loading the starter twice adds nothing new and keeps edits", async (t) => {
  const organizationId = await orgFor(t);
  const first = await loadStarterKnowledge({ organizationId });
  assert.equal(first.added, STARTER_DOCS.length);

  const about = (await listKnowledge({ organizationId })).find((d) => d.title === "About us");
  await updateKnowledge({ organizationId, docId: about.id, data: { body: "My own text" } });

  const second = await loadStarterKnowledge({ organizationId });
  assert.equal(second.added, 0);
  const again = (await listKnowledge({ organizationId })).find((d) => d.title === "About us");
  assert.equal(again.body, "My own text");
});

test("the agent's prompt carries the matching knowledge for an Instagram chat", async (t) => {
  const organizationId = await orgFor(t);
  await loadStarterKnowledge({ organizationId });
  const agent = await prisma.aIAgent.create({
    data: { organizationId, name: "Support", systemPrompt: "You are the assistant for {{organization}}." },
  });
  const contact = await prisma.contact.create({ data: { organizationId, waId: "ig-kb-1" } });
  const account = await prisma.instagramAccount.create({
    data: {
      organizationId,
      igUserId: `kb-${Math.random().toString(36).slice(2, 10)}`,
      username: "kb",
      accessToken: "x",
    },
  });
  const conversation = await prisma.conversation.create({
    data: {
      organizationId,
      contactId: contact.id,
      channel: "instagram",
      instagramAccountId: account.id,
    },
  });
  await prisma.message.create({
    data: {
      organizationId,
      contactId: contact.id,
      conversationId: conversation.id,
      instagramAccountId: account.id,
      direction: "inbound",
      type: "text",
      text: "what is your pricing?",
    },
  });

  const { buildSystemContent } = await import("../src/services/ai/agent.js");
  const history = await prisma.message.findMany({
    where: { conversationId: conversation.id },
    orderBy: { createdAt: "asc" },
  });
  const system = await buildSystemContent({
    agent,
    organization: { id: organizationId, name: "KB Org" },
    contact,
    conversation,
    history,
  });

  assert.match(system, /You are the assistant for KB Org/);
  assert.match(system, /## About us/);
  assert.match(system, /## How to talk/);
  assert.match(system, /## Pricing/);
  assert.doesNotMatch(system, /## Getting started/);
});
