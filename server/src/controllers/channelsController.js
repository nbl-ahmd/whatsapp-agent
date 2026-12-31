import { getChannelOverview, updateChannelSwitches } from "../services/channels/index.js";
import { callsAllowed } from "../services/calls/index.js";
import { ForbiddenError } from "../lib/errors.js";
import { setCallingForNumbers } from "../services/whatsapp/accounts.js";
import { ok } from "../utils/http.js";

export async function index(req, res) {
  return ok(res, await getChannelOverview({ organizationId: req.auth.organizationId }));
}

export async function update(req, res) {
  const { organizationId } = req.auth;
  const calls = req.params.channel === "whatsapp" ? req.body?.calls : undefined;
  if (calls === true && !(await callsAllowed(organizationId))) throw new ForbiddenError("Voice calls are not part of your account yet. Contact us.");
  // Meta first: if it refuses, the switch must not say that calls work.
  if (typeof calls === "boolean") await setCallingForNumbers({ organizationId, enabled: calls });
  const switches = await updateChannelSwitches({
    organizationId,
    channel: req.params.channel,
    data: req.body ?? {},
    req,
  });
  return ok(res, { switches });
}
