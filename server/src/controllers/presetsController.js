import { applyQuickStart, listQuickStarts } from "../services/presets/index.js";
import { created, ok } from "../utils/http.js";

export async function index(req, res) {
  return ok(res, { quickStarts: await listQuickStarts({ organizationId: req.auth.organizationId }) });
}

export async function apply(req, res) {
  return created(
    res,
    await applyQuickStart({ organizationId: req.auth.organizationId, userId: req.auth.userId, key: req.params.key, req }),
  );
}
