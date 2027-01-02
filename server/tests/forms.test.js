import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { answerNames, getFormSettings, listAnswers, saveForm, sendFormToCrm } from "../src/services/forms/index.js";
import { validateMapping } from "../src/services/forms/mapping.js";
import { createPresetForm, FORM_PRESETS } from "../src/services/forms/presets.js";
import { createIntegration } from "../src/services/integrations/index.js";
import { sendFlowMessage, sendFlowTemplateMessage } from "../src/services/messages/outbound.js";
import { processInboundMessage } from "../src/services/webhooks/process.js";
import { processInboundEvent } from "../src/services/workers/index.js";
import { createAutomation } from "../src/services/automation/index.js";

const run = Math.random().toString(36).slice(2, 8);
const realFetch = globalThis.fetch;
let count = 0;
let requests = [];
let reply = () => ({});

before(() => {
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    requests.push({ path: url.pathname, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    return Response.json(reply(url, init));
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `forms-${run}` } } });
  await prisma.$disconnect();
});

async function shop() {
  count += 1;
  const shopNo = count;
  requests = [];
  const { id: organizationId } = await prisma.organization.create({ data: { name: "Shop", slug: `forms-${run}-${count}` } });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "a", wabaId: `w-${run}-${count}`, accessToken: encryptSecret("EAA-t") },
  });
  const phoneNumber = await prisma.whatsAppPhoneNumber.create({
    data: { organizationId, whatsappAccountId: account.id, phoneNumberId: `forms-pn-${run}-${count}`, displayPhoneNumber: "+15550177", status: "CONNECTED", providerMode: "simulator" },
  });
  const send = (to, extra = {}) =>
    sendFlowMessage({ organizationId, phoneNumberId: phoneNumber.phoneNumberId, to, flowId: "flow1", bodyText: "Fill in", ...extra });
  let n = 0;
  const fillIn = async (from, answers) => {
    n += 1;
    const { message } = await processInboundMessage({
      phoneNumber,
      contacts: [],
      message: {
        from,
        id: `wamid.${run}.${shopNo}.${n}`,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: "interactive",
        interactive: { type: "nfm_reply", nfm_reply: { name: "flow", response_json: JSON.stringify(answers) } },
      },
    });
    const jobs = await prisma.job.findMany({ where: { organizationId } });
    const job = jobs.find(({ payload }) => payload.messageId === message.id && payload.type === "FLOW_COMPLETED");
    return processInboundEvent(job.payload);
  };
  const token = (message) => message.interactive.action.parameters.flow_token;
  return { organizationId, phoneNumber, send, fillIn, token };
}

const MAPPING = [
  { field: "name", to: "contact.name" },
  { field: "email", to: "contact.email" },
  { field: "size", to: "attribute.size" },
  { field: "time", to: "variable.call_time" },
];

test("answers are saved, put in place, and ready for the rules", async () => {
  const { organizationId, send, fillIn, token } = await shop();
  await saveForm({ organizationId, metaFlowId: "flow1", name: "Call me", mapping: MAPPING });
  await createAutomation({
    organizationId,
    name: "Morning",
    trigger: "FLOW_COMPLETED",
    conditions: [{ type: "variable_equals", key: "call_time", value: "morning" }],
    actions: [{ type: "send_message", text: "Talk in the morning, {{contact.name}}" }],
    isActive: true,
  });
  const { message } = await send("15550001");
  await prisma.contact.update({ where: { id: message.contactId }, data: { attributes: { floor: "2" } } });
  await fillIn("15550001", { flow_token: token(message), name: "Asha", email: "ASHA@example.com", size: ["S", "M"], time: "morning", tags: "vip" });

  const contact = await prisma.contact.findUnique({ where: { id: message.contactId } });
  assert.deepEqual([contact.name, contact.email, contact.attributes, contact.tags], ["Asha", "asha@example.com", { floor: "2", size: "S, M" }, []]);
  const answer = await prisma.message.findFirst({ where: { organizationId, type: "text", direction: "outbound" } });
  assert.equal(answer.text, "Talk in the morning, Asha");
  const [saved, ...more] = await listAnswers({ organizationId });
  assert.equal(more.length, 0);
  assert.equal(saved.form, "Call me");
  assert.ok(!saved.answers.some(({ name }) => name === "flow_token"));
});

test("a token works only for the customer and business it was sent to", async () => {
  const one = await shop();
  const two = await shop();
  await saveForm({ organizationId: two.organizationId, metaFlowId: "flow1", name: "Form", mapping: MAPPING });
  const { message } = await one.send("15550001");
  await one.fillIn("15550002", { flow_token: one.token(message), name: "Mallory" });
  await two.fillIn("15550001", { flow_token: one.token(message), name: "Mallory" });
  assert.equal((await prisma.flowSubmission.findUnique({ where: { token: one.token(message) } })).completedAt, null);
  assert.equal(await prisma.contact.count({ where: { name: "Mallory" } }), 0);
});

test("health answers go to a person and are not copied anywhere", async () => {
  const { organizationId, send, fillIn, token } = await shop();
  await saveForm({ organizationId, metaFlowId: "flow1", name: "Form", mapping: [{ field: "note", to: "attribute.note" }] });
  await prisma.whatsAppFlow.updateMany({ where: { organizationId }, data: { sendToCrm: true } });
  const { message } = await send("15550001");
  const result = await fillIn("15550001", { flow_token: token(message), note: "which medicine for fever" });
  assert.equal(result.ai.skipped, "medical-handoff");
  assert.equal((await prisma.contact.findUnique({ where: { id: message.contactId } })).attributes, null);
  assert.equal(await prisma.job.count({ where: { organizationId, topic: "form.crm" } }), 0);
});

test("every form gets its own token, also inside a template, and a repeat does not double", async () => {
  const { organizationId, phoneNumber, send, token } = await shop();
  const first = await send("15550001", { flowToken: "summer", idempotencyKey: "k1" });
  const again = await send("15550001", { flowToken: "summer", idempotencyKey: "k1" });
  assert.match(token(first.message), /^summer\..{32}$/);
  assert.equal(token(again.message), token(first.message));
  await sendFlowTemplateMessage({ organizationId, phoneNumberId: phoneNumber.phoneNumberId, to: "15550001", name: "form_tpl" });
  const rows = await prisma.flowSubmission.findMany({ where: { organizationId }, orderBy: { sentAt: "asc" } });
  assert.deepEqual(rows.map((row) => [row.metaFlowId, row.templateName]), [["flow1", null], [null, "form_tpl"]]);
  assert.match(rows[1].token, /^.{32}$/);
});

test("answers cannot be sent to places that matter", () => {
  for (const to of ["contact.tags", "contact.optedInAt", "variable.handoff", "variable._booking_quote", "attribute.__proto__", "attribute.a.b", "crm.lead", ""]) {
    assert.throws(() => validateMapping([{ field: "x", to }]), /not a place/, to);
  }
});

test("a CRM gets a lead with the answers", async () => {
  const { organizationId, send, fillIn, token } = await shop();
  await assert.rejects(saveForm({ organizationId, metaFlowId: "flow1", name: "Form", mapping: [], sendToCrm: true }), /Connect your CRM/);
  reply = (url) => (url.pathname.endsWith("/search") ? { results: [] } : { id: "77", properties: {} });
  await createIntegration({ organizationId, category: "crm", provider: "hubspot", name: "HubSpot", input: { accessToken: "pat" } });
  await saveForm({ organizationId, metaFlowId: "flow1", name: "Call me", mapping: [], sendToCrm: true });
  const { message } = await send("15550001");
  await fillIn("15550001", { flow_token: token(message), what_for: "A quote" });
  const [job] = await prisma.job.findMany({ where: { organizationId, topic: "form.crm" } });
  requests = [];
  await sendFormToCrm(job.payload);
  assert.match(JSON.stringify(requests), /WhatsApp form: Call me\\+nwhat for: A quote/);
});

test("a ready-made form is a draft with a rule that is switched off", async () => {
  const { organizationId, phoneNumber } = await shop();
  await prisma.whatsAppPhoneNumber.update({ where: { id: phoneNumber.id }, data: { providerMode: "meta" } });
  let id = 100;
  reply = () => ({ id: String((id += 1)), success: true });
  for (const [preset, { json, mapping }] of Object.entries(FORM_PRESETS).filter(([, { live }]) => !live)) {
    const { flow, rule } = await createPresetForm({ organizationId, preset, phoneNumberId: phoneNumber.phoneNumberId });
    const sent = requests.at(-1);
    assert.equal(sent.body.publish, undefined);
    const names = answerNames(JSON.parse(sent.body.flow_json));
    assert.deepEqual(names, answerNames(json));
    for (const { field } of mapping) assert.ok(names.includes(field), `${preset}: ${field}`);
    const saved = await prisma.automation.findUnique({ where: { id: rule.id } });
    assert.deepEqual([saved.isActive, saved.actions[0].flowId], [false, flow.id]);
  }
  // A second one of the same kind gets its own rule.
  assert.ok((await createPresetForm({ organizationId, preset: "lead", phoneNumberId: phoneNumber.phoneNumberId })).rule);

  reply = (url) =>
    url.pathname.endsWith("/assets")
      ? { data: [{ asset_type: "FLOW_JSON", download_url: "https://lookaside.fbsbx.com/flow.json" }] }
      : FORM_PRESETS.lead.json;
  const settings = await getFormSettings({ organizationId, metaFlowId: "101", phoneNumberId: phoneNumber.phoneNumberId });
  assert.deepEqual(settings.fields, ["name", "email", "interest", "time"]);
  assert.equal(settings.mapping.length, 4);
});
