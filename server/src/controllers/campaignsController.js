import {
  cancelCampaign,
  createCampaign,
  listCampaigns,
  scheduleCampaign,
  startCampaign,
} from "../services/campaigns/service.js";
import { messagesFree } from "../services/billing/guard.js";
import { created, ok } from "../utils/http.js";

const actor = (req) => ({ organizationId: req.auth.organizationId, userId: req.auth.userId, req });

export async function index(req, res) {
  const { organizationId } = req.auth;
  const [campaigns, messagesLeft] = await Promise.all([listCampaigns({ organizationId }), messagesFree(organizationId)]);
  return ok(res, { campaigns, messagesLeft });
}

export async function create(req, res) {
  const campaign = await createCampaign({ ...actor(req), data: req.body ?? {} });
  return created(res, { campaign });
}

export async function start(req, res) {
  const result = await startCampaign({
    ...actor(req),
    campaignId: req.params.id,
    expected: req.body?.expected,
  });
  return ok(res, result);
}

export async function schedule(req, res) {
  const result = await scheduleCampaign({
    ...actor(req),
    campaignId: req.params.id,
    sendAt: req.body?.sendAt,
    expected: req.body?.expected,
  });
  return ok(res, result);
}

export async function cancel(req, res) {
  await cancelCampaign({ ...actor(req), campaignId: req.params.id });
  return ok(res, { cancelled: true });
}
