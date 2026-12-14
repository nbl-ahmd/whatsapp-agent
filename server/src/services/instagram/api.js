import { env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";

/**
 * Calls to "Instagram API with Unified Login" (Facebook Login for Business).
 * Nothing outside this folder should know these addresses or response shapes.
 */

const graph = (path) => `https://graph.facebook.com/${env.instagram.graphVersion}${path}`;

async function call(url, { timeoutMs = 15_000, ...options } = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Meta's message only: request URLs carry tokens and secrets.
    throw new AppError(`Instagram: ${body.error?.message ?? `request failed (${response.status})`}`, {
      statusCode: 502,
      code: "instagram_error",
    });
  }
  return body;
}

/** The permissions live in the configuration (`config_id`), not in this URL. */
export function authorizeUrl({ redirectUri, state }) {
  const query = new URLSearchParams({
    client_id: env.instagram.appId,
    config_id: env.instagram.configId,
    redirect_uri: redirectUri,
    response_type: "code",
    override_default_response_type: "true",
    state,
  });
  return `https://www.facebook.com/${env.instagram.graphVersion}/dialog/oauth?${query}`;
}

/** Authorization code -> the client business's system-user token. */
export function exchangeCode({ code, redirectUri }) {
  const query = new URLSearchParams({
    client_id: env.instagram.appId,
    client_secret: env.instagram.appSecret,
    redirect_uri: redirectUri,
    code,
  });
  return call(`${graph("/oauth/access_token")}?${query}`);
}

/** Every account the client chose to share, which can be more than one. */
export async function listAssignedAccounts(accessToken) {
  const query = new URLSearchParams({ fields: "id,username", access_token: accessToken });
  const { data } = await call(`${graph("/me/assigned_instagram_accounts")}?${query}`);
  return data ?? [];
}

export function subscribeWebhooks({ igUserId, accessToken, fields }) {
  const query = new URLSearchParams({ subscribed_fields: fields, access_token: accessToken });
  return call(`${graph(`/${igUserId}/subscribed_apps`)}?${query}`, { method: "POST" });
}

/** Reply to someone who messaged the account. `to` is their Instagram-scoped id. */
export function sendText({ igUserId, accessToken, to, text }) {
  return call(graph(`/${igUserId}/messages`), {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ recipient: { id: to }, message: { text } }),
  });
}

/** The sender's public name. Meta allows this only for people who messaged us. */
export function getSender({ id, accessToken }) {
  return call(`${graph(`/${id}`)}?fields=name,username`, {
    // Runs inside the webhook request, which Meta expects answered quickly.
    timeoutMs: 3000,
    headers: { authorization: `Bearer ${accessToken}` },
  });
}

/** A direct message to whoever wrote a comment. Meta allows one, within 7 days. */
export function sendPrivateReply({ igUserId, accessToken, commentId, text }) {
  return call(graph(`/${igUserId}/messages`), {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text } }),
  });
}
