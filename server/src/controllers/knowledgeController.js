import {
  createKnowledge,
  deleteKnowledge,
  listKnowledge,
  loadStarterKnowledge,
  updateKnowledge,
} from "../services/knowledge/index.js";
import { created, ok } from "../utils/http.js";

export async function index(req, res) {
  const docs = await listKnowledge({ organizationId: req.auth.organizationId });
  return ok(res, { docs });
}

export async function create(req, res) {
  const doc = await createKnowledge({
    organizationId: req.auth.organizationId,
    data: req.body,
    req,
  });
  return created(res, { doc });
}

export async function update(req, res) {
  const doc = await updateKnowledge({
    organizationId: req.auth.organizationId,
    docId: req.params.id,
    data: req.body,
    req,
  });
  return ok(res, { doc });
}

export async function remove(req, res) {
  const result = await deleteKnowledge({
    organizationId: req.auth.organizationId,
    docId: req.params.id,
    req,
  });
  return ok(res, result);
}

export async function starter(req, res) {
  const result = await loadStarterKnowledge({ organizationId: req.auth.organizationId, req });
  return ok(res, result);
}
