import { logger } from "../lib/logger.js";
import * as links from "../services/auth/emailLinks.js";
import { changePassword, login, normalizeEmail, registerOrganization } from "../services/auth/service.js";
import { emailEnabled } from "../services/email/index.js";
import { created, ok } from "../utils/http.js";

export async function register(req, res) {
  const result = await registerOrganization({
    organizationName: req.body?.organizationName,
    name: req.body?.name,
    email: req.body?.email,
    password: req.body?.password,
    wantsManaged: req.body?.wantsManaged === true,
    wantsAi: req.body?.wantsAi === true,
    req,
  });
  return created(res, result);
}

export async function signIn(req, res) {
  const result = await login({ email: req.body?.email, password: req.body?.password, req });
  return ok(res, result);
}

/** The same answer, at the same speed, whether or not the address has an account. */
export async function forgotPassword(req, res) {
  links.requestPasswordReset({ email: normalizeEmail(req.body?.email) }).catch((error) =>
    logger.error("Could not send a password reset email", { error: error.message }),
  );
  return ok(res, { emailEnabled: emailEnabled() });
}

export async function resetPassword(req, res) {
  return ok(
    res,
    await links.resetPassword({ token: req.body?.token, newPassword: req.body?.newPassword, req }),
  );
}

export async function sendVerification(req, res) {
  return ok(res, await links.requestVerification({ userId: req.auth.userId }));
}

export async function verifyEmail(req, res) {
  return ok(res, await links.verifyEmail({ token: req.body?.token }));
}

export async function me(req, res) {
  return ok(res, { user: req.auth.user, organization: req.auth.organization });
}

export async function updatePassword(req, res) {
  const result = await changePassword({
    userId: req.auth.userId,
    organizationId: req.auth.organizationId,
    currentPassword: req.body?.currentPassword,
    newPassword: req.body?.newPassword,
  });
  return ok(res, result);
}
