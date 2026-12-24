import { getChannelOverview, updateChannelSwitches } from "../services/channels/index.js";
import { ok } from "../utils/http.js";

export async function index(req, res) {
  return ok(res, await getChannelOverview({ organizationId: req.auth.organizationId }));
}

export async function update(req, res) {
  const switches = await updateChannelSwitches({
    organizationId: req.auth.organizationId,
    channel: req.params.channel,
    data: req.body ?? {},
    req,
  });
  return ok(res, { switches });
}
