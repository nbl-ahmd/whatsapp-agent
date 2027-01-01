import {
  createFlow,
  deleteFlow,
  deprecateFlow,
  getFlow,
  getFlowAssets,
  getFlowJson,
  listFlows,
  publishFlow,
  updateFlow,
  uploadFlowJson,
} from "../services/whatsapp/flows.js";
import { getFormSettings, listAnswers, saveForm } from "../services/forms/index.js";
import { createPresetForm } from "../services/forms/presets.js";
import { asString } from "../lib/validate.js";
import { created, ok } from "../utils/http.js";

/** WhatsApp Flows management. Admin-only writes; reads are available to operators. */

export async function list(req, res) {
  const result = await listFlows({
    organizationId: req.auth.organizationId,
    phoneNumberId: asString(req.query.phoneNumberId, "phoneNumberId", { max: 64 }),
    wabaId: asString(req.query.wabaId, "wabaId", { max: 64 }),
    limit: req.query.limit,
    after: asString(req.query.after, "after", { max: 2048 }),
  });
  return ok(res, result);
}

export async function detail(req, res) {
  const result = await getFlow({
    organizationId: req.auth.organizationId,
    flowId: req.params.flowId,
    phoneNumberId: asString(req.query.phoneNumberId, "phoneNumberId", { max: 64 }),
    wabaId: asString(req.query.wabaId, "wabaId", { max: 64 }),
  });
  return ok(res, result);
}

export async function assets(req, res) {
  const result = await getFlowAssets({
    organizationId: req.auth.organizationId,
    flowId: req.params.flowId,
    phoneNumberId: asString(req.query.phoneNumberId, "phoneNumberId", { max: 64 }),
    wabaId: asString(req.query.wabaId, "wabaId", { max: 64 }),
  });
  return ok(res, result);
}

export async function json(req, res) {
  const result = await getFlowJson({
    organizationId: req.auth.organizationId,
    flowId: req.params.flowId,
    phoneNumberId: asString(req.query.phoneNumberId, "phoneNumberId", { max: 64 }),
    wabaId: asString(req.query.wabaId, "wabaId", { max: 64 }),
  });
  return ok(res, result);
}

export async function create(req, res) {
  const body = req.body ?? {};
  const result = await createFlow({
    organizationId: req.auth.organizationId,
    ...body,
    req,
  });
  return created(res, result);
}

export async function update(req, res) {
  const body = req.body ?? {};
  const result = await updateFlow({
    organizationId: req.auth.organizationId,
    flowId: req.params.flowId,
    ...body,
    req,
  });
  return ok(res, result);
}

export async function upload(req, res) {
  const body = req.body ?? {};
  const result = await uploadFlowJson({
    organizationId: req.auth.organizationId,
    flowId: req.params.flowId,
    ...body,
    req,
  });
  return ok(res, result);
}

export async function publish(req, res) {
  const result = await publishFlow({
    organizationId: req.auth.organizationId,
    flowId: req.params.flowId,
    ...(req.body ?? {}),
    req,
  });
  return ok(res, result);
}

export async function deprecate(req, res) {
  const result = await deprecateFlow({
    organizationId: req.auth.organizationId,
    flowId: req.params.flowId,
    ...(req.body ?? {}),
    req,
  });
  return ok(res, result);
}

export async function remove(req, res) {
  const result = await deleteFlow({
    organizationId: req.auth.organizationId,
    flowId: req.params.flowId,
    ...(req.body ?? {}),
    req,
  });
  return ok(res, result);
}

/** What customers filled in. Any team member may read it, as they can read the chats. */
export async function answers(req, res) {
  return ok(res, {
    answers: await listAnswers({
      organizationId: req.auth.organizationId,
      metaFlowId: asString(req.query.flowId, "flowId", { max: 128 }),
    }),
  });
}

export async function settings(req, res) {
  return ok(
    res,
    await getFormSettings({
      organizationId: req.auth.organizationId,
      metaFlowId: req.params.flowId,
      phoneNumberId: asString(req.query.phoneNumberId, "phoneNumberId", { max: 64 }),
    }),
  );
}

export async function saveSettings(req, res) {
  const { name, mapping, sendToCrm } = req.body ?? {};
  const form = await saveForm({
    organizationId: req.auth.organizationId,
    userId: req.auth.userId,
    metaFlowId: req.params.flowId,
    name,
    mapping,
    sendToCrm,
    req,
  });
  return ok(res, { form });
}

export async function createPreset(req, res) {
  const { preset, phoneNumberId } = req.body ?? {};
  return created(
    res,
    await createPresetForm({
      organizationId: req.auth.organizationId,
      userId: req.auth.userId,
      preset,
      phoneNumberId,
      baseUrl: `${req.protocol}://${req.get("host")}`,
      req,
    }),
  );
}
