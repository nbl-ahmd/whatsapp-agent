import { dismissOnboarding, getOnboarding } from "../services/onboarding/index.js";
import { getOrganization, requestIncludedAi, requestManagedAccount, updateOrganization } from "../services/organizations/service.js";
import { getOwnBilling } from "../services/billing/index.js";
import { getPlanUsage } from "../services/plans/index.js";
import { asString } from "../lib/validate.js";
import { ok } from "../utils/http.js";

export async function show(req, res) {
  const organization = await getOrganization({ organizationId: req.auth.organizationId });
  const usage = await getPlanUsage(req.auth.organizationId);
  return ok(res, { organization, usage });
}

export async function billing(req, res) {
  return ok(res, await getOwnBilling({ organizationId: req.auth.organizationId }));
}

export async function onboarding(req, res) {
  return ok(res, await getOnboarding({ organizationId: req.auth.organizationId }));
}

export async function updateOnboarding(req, res) {
  return ok(
    res,
    await dismissOnboarding({
      organizationId: req.auth.organizationId,
      dismissed: req.body?.dismissed === true,
    }),
  );
}

export async function requestManaged(req, res) {
  await requestManagedAccount({ organizationId: req.auth.organizationId, req });
  return ok(res, await getOnboarding({ organizationId: req.auth.organizationId }));
}

export async function requestAi(req, res) {
  await requestIncludedAi({ organizationId: req.auth.organizationId, req });
  return ok(res, await getOnboarding({ organizationId: req.auth.organizationId }));
}

export async function update(req, res) {
  const organization = await updateOrganization({
    organizationId: req.auth.organizationId,
    data: {
      name: req.body?.name === undefined ? undefined : asString(req.body.name, "name", { max: 120 }),
      timezone: req.body?.timezone,
    },
    req,
  });
  return ok(res, { organization });
}
