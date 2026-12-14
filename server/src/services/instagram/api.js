import { env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";

/**
 * Calls to "Instagram API with Instagram Login". Nothing outside this folder
 * should know these addresses or response shapes.
 */

const GRAPH = "https://graph.instagram.com";

export const SCOPES = [
  "instagram_business_basic",
  "instagram_business_manage_messages",
  "instagram_business_manage_comments",
];

async function call(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Meta's message only: request URLs carry tokens and secrets.
    throw new AppError(
      `Instagram: ${body.error?.message ?? body.error_message ?? `request failed (${response.status})`}`,
      { statusCode: 502, code: "instagram_error" },
    );
  }
  // Some responses wrap the result in a `data` array.
  return Array.isArray(body.data) ? body.data[0] : body;
}

export function authorizeUrl({ redirectUri, state }) {
  const query = new URLSearchParams({
    client_id: env.instagram.appId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES.join(","),
    state,
  });
  return `https://www.instagram.com/oauth/authorize?${query}`;
}

/** Authorization code -> short-lived token -> long-lived token (about 60 days). */
export async function exchangeCode({ code, redirectUri }) {
  const short = await call("https://api.instagram.com/oauth/access_token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.instagram.appId,
      client_secret: env.instagram.appSecret,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code,
    }),
  });
  const query = new URLSearchParams({
    grant_type: "ig_exchange_token",
    client_secret: env.instagram.appSecret,
    access_token: short.access_token,
  });
  return call(`${GRAPH}/access_token?${query}`);
}

export function refreshToken(accessToken) {
  const query = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: accessToken });
  return call(`${GRAPH}/refresh_access_token?${query}`);
}

export function getProfile(accessToken) {
  const query = new URLSearchParams({ fields: "user_id,username", access_token: accessToken });
  return call(`${GRAPH}/${env.instagram.graphVersion}/me?${query}`);
}

export function subscribeWebhooks({ igUserId, accessToken }) {
  const query = new URLSearchParams({
    subscribed_fields: "messages,messaging_postbacks,comments",
    access_token: accessToken,
  });
  return call(`${GRAPH}/${env.instagram.graphVersion}/${igUserId}/subscribed_apps?${query}`, {
    method: "POST",
  });
}
