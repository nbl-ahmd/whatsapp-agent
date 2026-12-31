import { dismissOnboarding, getOnboarding } from "../services/onboarding/index.js";
import { getOrganization, requestIncludedAi, requestManagedAccount, updateOrganization } from "../services/organizations/service.js";
import { getOwnBilling } from "../services/billing/index.js";
import { cancelPaymentRequest, createPaymentRequest } from "../services/billing/requests.js";
import { tellOperators } from "../services/billing/notify.js";
import { emailEnabled } from "../services/email/index.js";
import { getPlanUsage } from "../services/plans/index.js";
import { recordAudit } from "../lib/audit.js";
import { asBoolean, asString } from "../lib/validate.js";
import { ok } from "../utils/http.js";

export async function show(req, res) {
  const organization = await getOrganization({ organizationId: req.auth.organizationId });
  const usage = await getPlanUsage(req.auth.organizationId);
  return ok(res, { organization, usage, emailEnabled: emailEnabled() });
}

export async function billing(req, res) {
  return ok(res, await getOwnBilling({ organizationId: req.auth.organizationId }));
}

export async function reportPayment(req, res) {
  const { organizationId, user, organization } = req.auth;
  const { created, request } = await createPaymentRequest({ organizationId, data: req.body ?? {}, requestedBy: user.email });
  if (created) {
    await recordAudit({ organizationId, userId: req.auth.userId, action: "billing.payment_reported", entityType: "PaymentRequest", entityId: request.id, req });
    // Never make the client wait for, or fail because of, our own email.
    tellOperators({ request, business: organization.name });
  }
  return ok(res, await getOwnBilling({ organizationId }));
}

export async function cancelPayment(req, res) {
  const { organizationId } = req.auth;
  await cancelPaymentRequest({ organizationId, id: req.params.id });
  return ok(res, await getOwnBilling({ organizationId }));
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
      waitingEmails: asBoolean(req.body?.waitingEmails, "waitingEmails"),
    },
    req,
  });
  return ok(res, { organization });
}
