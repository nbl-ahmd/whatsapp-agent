import { env } from "../config/env.js";
import { UnauthorizedError, ValidationError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import { asString } from "../lib/validate.js";
import {
  completeConnection,
  disconnectAccount,
  isConfigured,
  listAccounts,
  redirectUri,
  startConnection,
} from "../services/instagram/accounts.js";
import { cancelPost, listPosts, schedulePost } from "../services/instagram/posts.js";
import { getReport } from "../services/instagram/report.js";
import { handleInstagramWebhook, verifyInstagramSignature } from "../services/instagram/webhook.js";
import { verifyChallenge } from "../services/webhooks/verify.js";
import { created, ok } from "../utils/http.js";

const actor = (req) => ({ organizationId: req.auth.organizationId, userId: req.auth.userId, req });

export async function index(req, res) {
  return ok(res, {
    configured: isConfigured(),
    redirectUri: redirectUri(),
    accounts: await listAccounts({ organizationId: req.auth.organizationId }),
  });
}

export async function connect(req, res) {
  return ok(res, { url: startConnection(actor(req)) });
}

export async function complete(req, res) {
  const result = await completeConnection({
    ...actor(req),
    code: asString(req.body?.code, "code", { required: true, max: 2000 }),
    state: asString(req.body?.state, "state", { required: true, max: 2000 }),
  });
  return created(res, result);
}

export async function disconnect(req, res) {
  await disconnectAccount({ ...actor(req), accountId: req.params.id });
  return ok(res, { disconnected: true });
}

export async function posts(req, res) {
  return ok(res, { posts: await listPosts({ organizationId: req.auth.organizationId }) });
}

export async function schedule(req, res) {
  return created(res, { post: await schedulePost({ ...actor(req), data: req.body ?? {} }) });
}

export async function cancel(req, res) {
  await cancelPost({ organizationId: req.auth.organizationId, postId: req.params.id });
  return ok(res, { cancelled: true });
}

export async function report(req, res) {
  return ok(res, {
    report: await getReport({
      organizationId: req.auth.organizationId,
      accountId: req.query.accountId,
    }),
  });
}

export async function verifyWebhook(req, res) {
  const result = verifyChallenge({
    mode: req.query["hub.mode"],
    token: req.query["hub.verify_token"],
    challenge: req.query["hub.challenge"],
    expectedToken: env.instagram.verifyToken,
  });
  if (!result.ok) throw new ValidationError("Webhook verification failed");
  return res.status(200).send(String(result.challenge));
}

export async function receiveWebhook(req, res) {
  const rawBody = req.rawBody?.toString("utf8") ?? "";
  const signedWith = verifyInstagramSignature(rawBody, req.get("x-hub-signature-256"));
  // Unsigned events are accepted only on a development machine with no secret.
  const { appSecret, altSecret } = env.instagram;
  const open = !env.isProduction && !appSecret && !altSecret && !env.meta.appSecret;
  if (!signedWith && !open) throw new UnauthorizedError("Invalid webhook signature");

  logger.info("Instagram webhook received", { signedWith });
  await handleInstagramWebhook({ payload: req.body });
  return res.sendStatus(200);
}
