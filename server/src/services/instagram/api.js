import { env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { unreachable } from "../../lib/unreachable.js";

/**
 * Calls to "Instagram API with Unified Login" (Facebook Login for Business).
 * Nothing outside this folder should know these addresses or response shapes.
 */

const graph = (path) => `https://graph.facebook.com/${env.instagram.graphVersion}${path}`;

async function call(url, { timeoutMs = 15_000, ...options } = {}) {
  let response;
  let text;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
    text = await response.text();
  } catch (error) {
    throw unreachable("Instagram", error, options.method);
  }
  let body = {};
  try {
    body = JSON.parse(text) ?? {};
  } catch {
    // Not JSON: the status below says enough.
  }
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
export function authorizeUrl({ app, redirectUri, state }) {
  const query = new URLSearchParams({
    client_id: app.appId,
    config_id: app.configId,
    redirect_uri: redirectUri,
    response_type: "code",
    override_default_response_type: "true",
    state,
  });
  return `https://www.facebook.com/${env.instagram.graphVersion}/dialog/oauth?${query}`;
}

/** Authorization code -> the client business's system-user token. */
export function exchangeCode({ app, code, redirectUri }) {
  const query = new URLSearchParams({
    client_id: app.appId,
    client_secret: app.appSecret,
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
export function sendText({ igUserId, accessToken, to, text, quickReplies = [] }) {
  const message = { text };
  // Tap-to-answer buttons under the message; the tap arrives as ordinary text.
  if (quickReplies.length) {
    message.quick_replies = quickReplies.map((title, index) => ({
      content_type: "text",
      title,
      payload: `choice:${index}`,
    }));
  }
  return call(graph(`/${igUserId}/messages`), {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ recipient: { id: to }, message }),
  });
}

/** "Seen" and "typing…" in the chat: `action` is `mark_seen` or `typing_on`. */
export function sendSenderAction({ igUserId, accessToken, to, action }) {
  return call(graph(`/${igUserId}/messages`), {
    method: "POST",
    timeoutMs: 5000,
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ recipient: { id: to }, sender_action: action }),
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

const bearer = (accessToken) => ({ authorization: `Bearer ${accessToken}` });

/** Step 1 of publishing: Meta downloads the media from `url` into a container. */
export function createContainer({ igUserId, accessToken, mediaType, url, caption }) {
  const media =
    mediaType === "reel" ? { media_type: "REELS", video_url: url } : { image_url: url };
  return call(graph(`/${igUserId}/media`), {
    method: "POST",
    headers: { ...bearer(accessToken), "content-type": "application/json" },
    body: JSON.stringify({ ...media, ...(caption ? { caption } : {}) }),
    timeoutMs: 30_000,
  });
}

export function getContainer({ containerId, accessToken }) {
  return call(`${graph(`/${containerId}`)}?fields=status_code,status`, {
    headers: bearer(accessToken),
  });
}

/** Step 2: this is what makes the post public. */
export function publishContainer({ igUserId, accessToken, containerId }) {
  return call(graph(`/${igUserId}/media_publish`), {
    method: "POST",
    headers: { ...bearer(accessToken), "content-type": "application/json" },
    body: JSON.stringify({ creation_id: containerId }),
    timeoutMs: 30_000,
  });
}

export function getProfile({ igUserId, accessToken }) {
  return call(`${graph(`/${igUserId}`)}?fields=followers_count,media_count`, {
    headers: bearer(accessToken),
  });
}

export function listMedia({ igUserId, accessToken }) {
  const fields = "id,caption,media_type,permalink,timestamp,like_count,comments_count";
  return call(`${graph(`/${igUserId}/media`)}?fields=${fields}&limit=12`, {
    headers: bearer(accessToken),
  });
}

/** Needs the `instagram_manage_insights` permission on the connection. */
export function getInsight({ igUserId, accessToken, metric, since, until }) {
  const query = new URLSearchParams({
    metric,
    period: "day",
    metric_type: "total_value",
    since: String(since),
    until: String(until),
  });
  return call(`${graph(`/${igUserId}/insights`)}?${query}`, { headers: bearer(accessToken) });
}
