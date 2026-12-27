import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { ConflictError, NotFoundError } from "../../lib/errors.js";
import { asBoolean, asEnum, asString, asStringArray } from "../../lib/validate.js";
import { STARTER_DOCS } from "./starter.js";

/**
 * The agent's knowledge base: short documents about the business that are
 * written into the prompt on every reply. Documents marked "always include"
 * (who we are, how to talk) are always sent; the rest are picked by matching the
 * customer's words, so a small base never needs a vector index.
 */

export const KNOWLEDGE_CHANNELS = Object.freeze(["whatsapp", "instagram"]);

const ALWAYS_BUDGET = 3500;
const MATCHED_BUDGET = 3500;
const MAX_MATCHED = 4;
const MAX_BODY = 6000;

const STOP_WORDS = new Set(
  "a an and are as at be but by can do for from has have how i if in is it me my of on or our so that the their there this to us was we what when where which who why will with you your hi hello hey please thanks thank".split(
    " ",
  ),
);

export function tokenize(text) {
  return String(text ?? "")
    .toLowerCase()
    // Marks (\p{M}) are the vowel signs of Malayalam, Hindi and others: part of the word.
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
}

/** The word itself, or a longer form of it: "cottages" for "cottage", "മുറിയുടെ" for "മുറി". */
function mentions(terms, word) {
  if (terms.has(word)) return true;
  for (const term of terms) if (term.length >= 4 && word.startsWith(term)) return true;
  return false;
}

/** How well a document answers these words: title and tags count for more. */
export function scoreDoc(doc, queryWords) {
  if (!queryWords.length) return 0;
  const title = new Set(tokenize(doc.title));
  const tags = new Set(doc.tags.flatMap((tag) => tokenize(tag)));
  const body = new Set(tokenize(doc.body));
  let score = 0;
  for (const word of new Set(queryWords)) {
    if (mentions(title, word)) score += 4;
    if (mentions(tags, word)) score += 3;
    if (body.has(word)) score += 1;
  }
  return score;
}

function appliesToChannel(doc, channel) {
  return !doc.channels.length || doc.channels.includes(channel);
}

function fit(docs, budget) {
  const picked = [];
  let used = 0;
  for (const doc of docs) {
    const length = doc.title.length + doc.body.length + 8;
    if (used + length > budget && picked.length) continue;
    picked.push(doc);
    used += length;
  }
  return picked;
}

/** Choose what to show the model for this channel and these customer words. */
export function selectKnowledge(docs, { channel, query }) {
  const usable = docs.filter((doc) => doc.isActive && appliesToChannel(doc, channel));
  const always = fit(
    usable.filter((doc) => doc.alwaysInclude),
    ALWAYS_BUDGET,
  );
  const words = tokenize(query);
  const matched = usable
    .filter((doc) => !doc.alwaysInclude)
    .map((doc) => ({ doc, score: scoreDoc(doc, words) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHED)
    .map((entry) => entry.doc);
  return [...always, ...fit(matched, MATCHED_BUDGET)];
}

/** The knowledge block for the prompt, or "" when there is nothing to say. */
export function renderKnowledge(docs) {
  if (!docs.length) return "";
  const body = docs.map((doc) => `## ${doc.title}\n${doc.body.trim()}`).join("\n\n");
  return [
    "KNOWLEDGE BASE (the only facts you may state about the business):",
    body,
    "Answer questions about the business only from the knowledge above. If it does not cover the question, say you will check and offer to bring in a person; never invent prices, dates, features or promises.",
  ].join("\n\n");
}

export async function knowledgeFor({ organizationId, channel, query }) {
  const docs = await prisma.knowledgeDoc.findMany({
    where: { organizationId, isActive: true },
    orderBy: { createdAt: "asc" },
  });
  return renderKnowledge(selectKnowledge(docs, { channel, query }));
}

export function listKnowledge({ organizationId }) {
  return prisma.knowledgeDoc.findMany({
    where: { organizationId },
    orderBy: [{ alwaysInclude: "desc" }, { createdAt: "asc" }],
  });
}

function fields(data, { partial }) {
  const out = {};
  const set = (key, value) => {
    if (value !== undefined) out[key] = value;
  };
  if (!partial || data.title !== undefined) {
    set("title", asString(data.title, "title", { required: true, max: 120 }));
  }
  if (!partial || data.body !== undefined) {
    set("body", asString(data.body, "body", { required: true, max: MAX_BODY }));
  }
  if (data.tags !== undefined) set("tags", asStringArray(data.tags, "tags", { max: 20, itemMaxLength: 40 }));
  else if (!partial) out.tags = [];
  if (data.channels !== undefined) {
    const channels = asStringArray(data.channels, "channels", { max: 5, itemMaxLength: 20 });
    for (const channel of channels) asEnum(channel, "channels", KNOWLEDGE_CHANNELS, { required: true });
    set("channels", channels);
  } else if (!partial) out.channels = [];
  set("alwaysInclude", asBoolean(data.alwaysInclude, "alwaysInclude"));
  set("isActive", asBoolean(data.isActive, "isActive"));
  return out;
}

async function requireDoc({ organizationId, docId }) {
  const doc = await prisma.knowledgeDoc.findFirst({ where: { id: docId, organizationId } });
  if (!doc) throw new NotFoundError("Knowledge document not found");
  return doc;
}

export async function createKnowledge({ organizationId, data, req = null }) {
  const values = fields(data ?? {}, { partial: false });
  const clash = await prisma.knowledgeDoc.findUnique({
    where: { organizationId_title: { organizationId, title: values.title } },
  });
  if (clash) throw new ConflictError("A document with that title already exists");

  const doc = await prisma.knowledgeDoc.create({ data: { organizationId, ...values } });
  await recordAudit({
    organizationId,
    action: "knowledge.created",
    entityType: "KnowledgeDoc",
    entityId: doc.id,
    req,
  });
  return doc;
}

export async function updateKnowledge({ organizationId, docId, data, req = null }) {
  const doc = await requireDoc({ organizationId, docId });
  const values = fields(data ?? {}, { partial: true });
  if (values.title && values.title !== doc.title) {
    const clash = await prisma.knowledgeDoc.findUnique({
      where: { organizationId_title: { organizationId, title: values.title } },
    });
    if (clash) throw new ConflictError("A document with that title already exists");
  }
  const updated = await prisma.knowledgeDoc.update({ where: { id: doc.id }, data: values });
  await recordAudit({
    organizationId,
    action: "knowledge.updated",
    entityType: "KnowledgeDoc",
    entityId: doc.id,
    metadata: { fields: Object.keys(values) },
    req,
  });
  return updated;
}

export async function deleteKnowledge({ organizationId, docId, req = null }) {
  const doc = await requireDoc({ organizationId, docId });
  await prisma.knowledgeDoc.delete({ where: { id: doc.id } });
  await recordAudit({
    organizationId,
    action: "knowledge.deleted",
    entityType: "KnowledgeDoc",
    entityId: docId,
    metadata: { title: doc.title },
    req,
  });
  return { deleted: true };
}

/** Add the starter documents that are not there yet; never overwrite edits. */
export async function loadStarterKnowledge({ organizationId, req = null }) {
  const existing = new Set(
    (await prisma.knowledgeDoc.findMany({ where: { organizationId }, select: { title: true } })).map(
      (doc) => doc.title,
    ),
  );
  const missing = STARTER_DOCS.filter((doc) => !existing.has(doc.title));
  if (missing.length) {
    await prisma.knowledgeDoc.createMany({
      data: missing.map((doc) => ({ organizationId, ...doc })),
    });
  }
  await recordAudit({
    organizationId,
    action: "knowledge.starter_loaded",
    entityType: "KnowledgeDoc",
    metadata: { added: missing.length },
    req,
  });
  return { added: missing.length, total: STARTER_DOCS.length };
}
