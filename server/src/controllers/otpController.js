import { prisma } from "../db/prisma.js";
import { UnauthorizedError, ValidationError } from "../lib/errors.js";
import { asString } from "../lib/validate.js";
import { organizationForApiKey } from "../services/auth/apiKeys.js";
import { requestOtp, verifyOtp } from "../services/otp/service.js";
import { created, ok } from "../utils/http.js";

/** The tenant comes from the session or the API key, never from the body. */
async function tenant(req) {
  const organizationId =
    req.auth?.organizationId ?? (await organizationForApiKey(req.get("x-api-key")));
  if (!organizationId) throw new UnauthorizedError("Sign in or send a valid x-api-key header");
  return organizationId;
}

export async function send(req, res) {
  const organizationId = await tenant(req);
  const body = req.body ?? {};
  const number = await prisma.whatsAppPhoneNumber.findFirst({
    where: {
      organizationId,
      ...(body.phoneNumberId ? { phoneNumberId: String(body.phoneNumberId) } : {}),
    },
    orderBy: { createdAt: "asc" },
  });
  if (!number) throw new ValidationError("Choose one of your connected numbers");

  const result = await requestOtp({
    organizationId,
    phoneNumberId: number.phoneNumberId,
    to: asString(body.to, "to", { required: true, max: 32 }),
    templateName: asString(body.templateName, "templateName", { max: 512 }),
    language: asString(body.language, "language", { max: 16 }) ?? "en_US",
  });
  return created(res, result);
}

export async function verify(req, res) {
  const organizationId = await tenant(req);
  const verified = await verifyOtp({
    organizationId,
    to: asString(req.body?.to, "to", { required: true, max: 32 }),
    code: asString(req.body?.code, "code", { required: true, max: 12 }),
  });
  return ok(res, { verified });
}
