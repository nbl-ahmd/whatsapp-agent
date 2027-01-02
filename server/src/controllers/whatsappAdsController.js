import { getAdReport, setAdSharing } from "../services/whatsapp/ads.js";
import { ok } from "../utils/http.js";

export async function report(req, res) {
  return ok(res, await getAdReport({ organizationId: req.auth.organizationId }));
}

export async function sharing(req, res) {
  const { accountId, share } = req.body ?? {};
  return ok(
    res,
    await setAdSharing({ organizationId: req.auth.organizationId, userId: req.auth.userId, accountId, share, req }),
  );
}
