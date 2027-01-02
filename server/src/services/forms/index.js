import { randomBytes } from "node:crypto";
import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { QUEUE_TOPIC } from "../../lib/constants.js";
import { ValidationError } from "../../lib/errors.js";
import { queue } from "../../lib/queue.js";
import { asBoolean, asString } from "../../lib/validate.js";
import { resolveAdapter } from "../integrations/index.js";
import { getFlowJson } from "../whatsapp/flows.js";
import { LIVE_BOOKING, LIVE_BOOKING_ANSWERS } from "./live.js";
import { asText, readMapping, validateMapping } from "./mapping.js";

/**
 * Forms a customer fills in inside WhatsApp, and what becomes of the answers.
 *
 * Every form we send carries a random token of ours. The answers bring it back, and
 * it says which form, customer and business they belong to.
 */

const buttonAction = (template) =>
  template?.components?.find((part) => String(part?.sub_type).toLowerCase() === "flow")?.parameters?.find(
    (parameter) => parameter?.action,
  )?.action ?? null;

const formParameters = (interactive) => (interactive?.type === "flow" ? interactive.action?.parameters : null) ?? null;

/** The form a message opens, or null when it opens none. */
export function formIn({ interactive, template }) {
  const parameters = formParameters(interactive) ?? buttonAction(template);
  if (!parameters) return null;
  return {
    parameters,
    metaFlowId: parameters.flow_id ?? null,
    templateName: template?.name ?? null,
  };
}

/** Give an outgoing form its token. A token someone set is kept in front, so rules can still look for it. */
export async function withFormToken(message) {
  const form = formIn(message);
  if (!form) return message;
  const copy = { ...message, interactive: structuredClone(message.interactive), template: structuredClone(message.template) };
  const { parameters } = formIn(copy);
  const given = String(parameters.flow_token ?? "").trim();
  const random = randomBytes(24).toString("base64url");
  parameters.flow_token = given && given !== "unused" ? `${given.slice(0, 200)}.${random}` : random;
  const live = form.metaFlowId
    ? await prisma.whatsAppFlow.count({
        where: { organizationId: message.organizationId, metaFlowId: String(form.metaFlowId), kind: LIVE_BOOKING },
      })
    : 0;
  if (live) {
    // Its first screen comes from us too.
    parameters.flow_action = "data_exchange";
    delete parameters.flow_action_payload;
  }
  return copy;
}

/** Remember who a form went to. A repeated send returns the first message, so nothing doubles. */
export async function recordFormSent(message) {
  const form = formIn(message);
  if (!form) return;
  await prisma.flowSubmission.createMany({
    data: [
      {
        organizationId: message.organizationId,
        contactId: message.contactId,
        conversationId: message.conversationId,
        metaFlowId: form.metaFlowId,
        templateName: form.templateName,
        token: form.parameters.flow_token,
      },
    ],
    skipDuplicates: true,
  });
}

/** Save the answers. Null when the form was not sent to this customer by this business. */
export async function saveAnswers({ organizationId, contactId, messageId, flowResponse }) {
  const { flow_token: token, ...answers } = flowResponse?.data ?? {};
  if (!token) return null;
  const { count } = await prisma.flowSubmission.updateMany({
    where: { token: String(token), organizationId, contactId },
    data: { answers, messageId, completedAt: new Date() },
  });
  return count ? prisma.flowSubmission.findUnique({ where: { token: String(token) } }) : null;
}

/** Put the answers where the business asked for them. Doing it twice changes nothing. */
export async function applyAnswers(submission) {
  const { organizationId, metaFlowId, contactId, conversationId, answers } = submission;
  const form = metaFlowId
    ? await prisma.whatsAppFlow.findUnique({ where: { organizationId_metaFlowId: { organizationId, metaFlowId } } })
    : null;
  if (!form) return;
  const { contact, attributes, variables } = readMapping(form.mapping, answers);

  if (Object.keys(contact).length || Object.keys(attributes).length) {
    const saved = await prisma.contact.findUniqueOrThrow({ where: { id: contactId }, select: { attributes: true } });
    await prisma.contact.update({
      where: { id: contactId },
      data: { ...contact, attributes: { ...(saved.attributes ?? {}), ...attributes } },
    });
  }
  if (conversationId && Object.keys(variables).length) {
    const saved = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { variables: true } });
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { variables: { ...(saved.variables ?? {}), ...variables } },
    });
  }
  if (form.sendToCrm) {
    await queue.enqueue(
      QUEUE_TOPIC.FORM_TO_CRM,
      { organizationId, submissionId: submission.id },
      { dedupeKey: `form-crm:${submission.messageId}` },
    );
  }
}

/** Queue handler: a slow CRM must not hold up the answer to the customer. */
export async function sendFormToCrm({ organizationId, submissionId }) {
  const submission = await prisma.flowSubmission.findFirst({
    where: { id: submissionId, organizationId },
    include: { contact: true },
  });
  if (!submission) return;
  const { contact, answers, metaFlowId } = submission;
  const form = await prisma.whatsAppFlow.findUnique({
    where: { organizationId_metaFlowId: { organizationId, metaFlowId } },
  });
  if (!form?.sendToCrm) return;
  const crm = await resolveAdapter({ organizationId, category: "crm" });
  const lines = Object.entries(answers ?? {}).map(([key, value]) => `${key.replaceAll("_", " ")}: ${asText(value)}`);
  await crm.createLead({
    email: contact.email ?? undefined,
    name: contact.name ?? contact.profileName ?? undefined,
    phone: contact.waId ? `+${contact.waId}` : (contact.phone ?? undefined),
    note: [`WhatsApp form: ${form.name}`, ...lines].join("\n"),
  });
}

/** The names of the answers a form sends, read from its "complete" buttons. */
export function answerNames(flowJson) {
  const names = new Set();
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    if (value.name === "complete" && value.payload && typeof value.payload === "object") {
      Object.keys(value.payload).forEach((name) => names.add(name));
    }
    Object.values(value).forEach(visit);
  };
  visit(flowJson?.screens);
  names.delete("flow_token");
  return [...names];
}

export function listForms({ organizationId }) {
  return prisma.whatsAppFlow.findMany({ where: { organizationId }, orderBy: { createdAt: "desc" } });
}

const crmConnected = async (organizationId) =>
  (await prisma.integration.count({ where: { organizationId, category: "crm", isActive: true, status: "active" } })) > 0;

export async function getFormSettings({ organizationId, metaFlowId, phoneNumberId }) {
  const [{ flowJson }, saved, hasCrm] = await Promise.all([
    getFlowJson({ organizationId, flowId: metaFlowId, phoneNumberId }),
    prisma.whatsAppFlow.findUnique({ where: { organizationId_metaFlowId: { organizationId, metaFlowId } } }),
    crmConnected(organizationId),
  ]);
  return {
    // This one is finished by us, so its answers are not in its buttons.
    fields: saved?.kind === LIVE_BOOKING ? LIVE_BOOKING_ANSWERS : answerNames(flowJson),
    mapping: saved?.mapping ?? [],
    sendToCrm: saved?.sendToCrm ?? false,
    crmConnected: hasCrm,
  };
}

export async function saveForm({ organizationId, metaFlowId, name, kind, mapping, sendToCrm, userId = null, req = null }) {
  const id = asString(metaFlowId, "form", { required: true, max: 128 });
  const data = {
    name: asString(name, "name", { required: true, max: 128 }),
    mapping: validateMapping(mapping),
    sendToCrm: asBoolean(sendToCrm, "sendToCrm") ?? false,
  };
  if (data.sendToCrm && !(await crmConnected(organizationId))) {
    throw new ValidationError("Connect your CRM under Integrations first");
  }
  const form = await prisma.whatsAppFlow.upsert({
    where: { organizationId_metaFlowId: { organizationId, metaFlowId: id } },
    update: data,
    create: { ...data, organizationId, metaFlowId: id, ...(kind ? { kind } : {}) },
  });
  await recordAudit({
    organizationId,
    userId,
    action: "whatsapp.form.saved",
    entityType: "WhatsAppFlow",
    entityId: id,
    metadata: { fields: data.mapping.length, sendToCrm: data.sendToCrm },
    req,
  });
  return form;
}

/** Filled-in forms, newest first. */
export async function listAnswers({ organizationId, metaFlowId = null }) {
  const [rows, forms] = await Promise.all([
    prisma.flowSubmission.findMany({
      where: { organizationId, completedAt: { not: null }, ...(metaFlowId ? { metaFlowId } : {}) },
      orderBy: { completedAt: "desc" },
      take: 200,
      include: { contact: { select: { id: true, name: true, profileName: true, waId: true } } },
    }),
    listForms({ organizationId }),
  ]);
  const names = new Map(forms.map((form) => [form.metaFlowId, form.name]));
  return rows.map(({ id, contact, conversationId, answers, completedAt, metaFlowId: form, templateName }) => ({
    id,
    contact,
    conversationId,
    completedAt,
    form: names.get(form) ?? templateName ?? null,
    answers: Object.entries(answers ?? {}).map(([name, value]) => ({ name, value: asText(value) })),
  }));
}
