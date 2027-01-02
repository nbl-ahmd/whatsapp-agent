import { env } from "../../config/env.js";
import { ExternalServiceError } from "../../lib/errors.js";
import { unreachable } from "../../lib/unreachable.js";

/**
 * Low-level Meta Graph API client. This is the only place that knows about
 * Graph API URLs, versions and error envelopes. Everything above it speaks the
 * provider-neutral `service.js` interface.
 */

const DEFAULT_TIMEOUT_MS = 15000;

/** Meta's most common refusals during setup, with what to do. The rest keep Meta's own words. */
export function plainGraphError(error, status) {
  if (error?.code === 190) {
    return `Meta no longer accepts this access token. Make a new one in Meta and save it under Connection. Meta said: ${error.message}`;
  }
  if (error?.code === 100 && error.error_subcode === 33) {
    return `Meta did not find that ID, or your access token may not use it. Check the ID, and that the token is from the same business. Meta said: ${error.message}`;
  }
  if (error?.code === 10 || (error?.code >= 200 && error?.code < 300)) {
    return `Your access token is missing a permission. Meta said: ${error.message}`;
  }
  if (status >= 500 || [1, 2].includes(error?.code)) {
    return `Meta has a problem right now. Try again in a few minutes.${error?.message ? ` Meta said: ${error.message}` : ""}`;
  }
  return error?.message || `Meta refused the request (${status}).`;
}

export function buildGraphUrl(path, baseUrl, version) {
  // Pagination links returned by Graph are absolute; use them unchanged.
  if (/^https?:\/\//i.test(path)) return path;

  const base = (baseUrl || env.meta.graphApiBaseUrl || "https://graph.facebook.com").replace(
    /\/$/,
    "",
  );
  const apiVersion = version || env.meta.graphApiVersion;
  return `${base}/${apiVersion}${path}`;
}

/**
 * @param {string} path e.g. `/123/messages` (absolute URLs are accepted too)
 * @param {object} [options]
 * @param {"GET"|"POST"|"PATCH"|"DELETE"} [options.method]
 * @param {object} [options.body] JSON body
 * @param {FormData} [options.formData] multipart body (Content-Type is set by fetch)
 * @param {string} [options.accessToken]
 * @param {string} [options.baseUrl]
 * @param {string} [options.version]
 * @param {typeof fetch} [options.fetchImpl]
 */
export async function callGraphApi(path, options = {}) {
  const {
    method = "GET",
    body,
    formData,
    baseUrl,
    version,
    fetchImpl = fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options;

  // No fallback here: the caller decides whose token may be used.
  const { accessToken } = options;
  if (!accessToken) {
    throw new ExternalServiceError(
      "No WhatsApp access token available. Add one on the WhatsApp page, under Connection.",
    );
  }

  const headers = { Authorization: `Bearer ${accessToken}` };
  let requestBody;
  if (formData !== undefined) {
    requestBody = formData;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    requestBody = JSON.stringify(body);
  }

  let response;
  let text;
  try {
    response = await fetchImpl(buildGraphUrl(path, baseUrl, version), {
      method,
      headers,
      body: requestBody,
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await response.text();
  } catch (error) {
    throw unreachable("Meta", error, method);
  }

  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (!response.ok) {
    const graphError = data?.error;
    throw new ExternalServiceError(
      plainGraphError(graphError, response.status),
      // Without the query: looking up a token puts that token in it.
      { status: response.status, path: path.split("?")[0], error: graphError },
    );
  }

  return data;
}

function queryString(params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    query.set(key, String(value));
  }
  const serialized = query.toString();
  return serialized ? `?${serialized}` : "";
}

export function sendMessage(phoneNumberId, payload, options = {}) {
  return callGraphApi(`/${phoneNumberId}/messages`, {
    ...options,
    method: "POST",
    body: payload,
  });
}

/** Show or hide the call button on a number, and let its calls reach us. */
export function setCalling(phoneNumberId, enabled, options = {}) {
  return callGraphApi(`/${encodeURIComponent(phoneNumberId)}/settings`, {
    ...options,
    method: "POST",
    body: { calling: { status: enabled ? "ENABLED" : "DISABLED" } },
  });
}

/** Answer, refuse or end a voice call. */
export function sendCallAction(phoneNumberId, { callId, action, sdp }, options = {}) {
  return callGraphApi(`/${encodeURIComponent(phoneNumberId)}/calls`, {
    ...options,
    method: "POST",
    body: {
      messaging_product: "whatsapp",
      call_id: callId,
      action,
      ...(sdp ? { session: { sdp_type: "answer", sdp } } : {}),
    },
  });
}

/** Store a file with Meta so a message can refer to it by id. */
export function uploadMedia(phoneNumberId, { data, type, filename }, options = {}) {
  const formData = new FormData();
  formData.append("messaging_product", "whatsapp");
  formData.append("type", type);
  formData.append("file", data instanceof Blob ? data : new Blob([data], { type }), filename);
  return callGraphApi(`/${phoneNumberId}/media`, { ...options, method: "POST", formData });
}

export function getPhoneNumber(phoneNumberId, options = {}) {
  const fields =
    options.fields ||
    "id,display_phone_number,verified_name,quality_rating,status,platform_type,code_verification_status";
  return callGraphApi(`/${phoneNumberId}?fields=${fields}`, options);
}

/** Activate a number on Cloud API. Meta offers no button for this, only the API. */
export function registerPhoneNumber(phoneNumberId, pin, options = {}) {
  return callGraphApi(`/${encodeURIComponent(phoneNumberId)}/register`, {
    ...options,
    method: "POST",
    body: { messaging_product: "whatsapp", pin },
  });
}

// ---------------------------------------------------------------------------
// WhatsApp Business Accounts
// ---------------------------------------------------------------------------

export function getWaba(wabaId, options = {}) {
  const fields =
    options.fields || "id,name,timezone_id,account_review_status,message_template_namespace";
  return callGraphApi(
    `/${encodeURIComponent(wabaId)}${queryString({ fields })}`,
    options,
  );
}

export function getWabaPhoneNumbers(wabaId, options = {}) {
  const fields =
    options.fields ||
    "id,display_phone_number,verified_name,quality_rating,status,platform_type,code_verification_status";
  return callGraphApi(
    `/${encodeURIComponent(wabaId)}/phone_numbers${queryString({
      fields,
      limit: options.limit,
      after: options.after,
      before: options.before,
    })}`,
    options,
  );
}

/**
 * What Meta knows about a token: whether it works, its permissions, and the
 * accounts each permission is limited to. Meta only takes it in the query.
 */
export function inspectToken(token, options = {}) {
  return callGraphApi(`/debug_token${queryString({ input_token: token })}`, options);
}

/**
 * Swap the code from the Embedded Signup popup for the customer's business token.
 * Meta takes the app secret in the query, so no error from here may carry the URL.
 */
export async function exchangeSignupCode({ appId, appSecret, code }) {
  const query = queryString({ client_id: appId, client_secret: appSecret, code });
  let response;
  let data;
  try {
    response = await fetch(buildGraphUrl(`/oauth/access_token${query}`), {
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    data = JSON.parse(await response.text());
  } catch (error) {
    if (!response || !(error instanceof SyntaxError)) throw unreachable("Meta", error);
    data = {};
  }
  if (!response.ok || !data?.access_token) {
    throw new ExternalServiceError(plainGraphError(data?.error, response.status), {
      status: response.status,
      error: data?.error,
    });
  }
  return data;
}

/** The app a token was made for. */
export function getTokenApp(options = {}) {
  return callGraphApi("/app?fields=id", options);
}

export function getBusinesses(options = {}) {
  return callGraphApi("/me/businesses?fields=id&limit=25", options);
}

/** @param {"owned"|"client"} kind */
export function getBusinessWabas(businessId, kind, options = {}) {
  return callGraphApi(
    `/${encodeURIComponent(businessId)}/${kind}_whatsapp_business_accounts?fields=id&limit=25`,
    options,
  );
}

/** Apps currently subscribed to this WABA (i.e. whose webhooks receive events). */
export function getSubscribedApps(wabaId, options = {}) {
  return callGraphApi(`/${encodeURIComponent(wabaId)}/subscribed_apps`, options);
}

/** Subscribe this app to the WABA so Meta delivers its webhooks here. */
export function subscribeApp(wabaId, options = {}) {
  return callGraphApi(`/${encodeURIComponent(wabaId)}/subscribed_apps`, {
    ...options,
    method: "POST",
  });
}

/** Where an account's ad results go. Meta returns the one it has, or makes one. */
export function openAdDataset(wabaId, options = {}) {
  return callGraphApi(`/${encodeURIComponent(wabaId)}/dataset`, { ...options, method: "POST", body: {} });
}

export function sendAdEvent(datasetId, event, options = {}) {
  return callGraphApi(`/${encodeURIComponent(datasetId)}/events`, { ...options, method: "POST", body: { data: [event] } });
}

/** The key WhatsApp locks form requests with before sending them to us. */
export function setFlowPublicKey(phoneNumberId, publicKey, options = {}) {
  return callGraphApi(`/${encodeURIComponent(phoneNumberId)}/whatsapp_business_encryption`, {
    ...options,
    method: "POST",
    body: { business_public_key: publicKey },
  });
}

/** Ask for the contacts or old chats of a number that is also in the Business app. Once each. */
export function requestBusinessAppData(phoneNumberId, syncType, options = {}) {
  return callGraphApi(`/${encodeURIComponent(phoneNumberId)}/smb_app_data`, {
    ...options,
    method: "POST",
    body: { messaging_product: "whatsapp", sync_type: syncType },
  });
}

/** Stop delivering this WABA's webhooks to our app. */
export function unsubscribeApp(wabaId, options = {}) {
  return callGraphApi(`/${encodeURIComponent(wabaId)}/subscribed_apps`, { ...options, method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Message templates
// ---------------------------------------------------------------------------

export function getTemplates(wabaId, options = {}) {
  const fields =
    options.fields ||
    "id,name,status,category,language,components,parameter_format,quality_score,rejected_reason,last_updated_time,previous_category,sub_category";
  return callGraphApi(
    `/${encodeURIComponent(wabaId)}/message_templates${queryString({
      fields,
      status: options.status,
      limit: options.limit,
      after: options.after,
      before: options.before,
    })}`,
    options,
  );
}

export function getTemplate(templateId, options = {}) {
  const fields =
    options.fields ||
    "id,name,status,category,language,components,parameter_format,quality_score,rejected_reason,last_updated_time,previous_category,sub_category";
  return callGraphApi(
    `/${encodeURIComponent(templateId)}${queryString({ fields })}`,
    options,
  );
}

export function createTemplate(wabaId, template, options = {}) {
  return callGraphApi(`/${encodeURIComponent(wabaId)}/message_templates`, {
    ...options,
    method: "POST",
    body: template,
  });
}

export function updateTemplate(templateId, updates, options = {}) {
  return callGraphApi(`/${encodeURIComponent(templateId)}`, {
    ...options,
    method: "POST",
    body: updates,
  });
}

export function deleteTemplate(wabaId, { hsmId, name, hsmIds } = {}, options = {}) {
  const params = {};
  if (Array.isArray(hsmIds) && hsmIds.length > 0) params.hsm_ids = JSON.stringify(hsmIds);
  if (hsmId) params.hsm_id = hsmId;
  if (name) params.name = name;
  return callGraphApi(
    `/${encodeURIComponent(wabaId)}/message_templates${queryString(params)}`,
    { ...options, method: "DELETE" },
  );
}

// ---------------------------------------------------------------------------
// WhatsApp Flows
// ---------------------------------------------------------------------------

const FLOW_FIELDS =
  "id,name,status,categories,validation_errors,json_version,data_api_version,endpoint_uri,preview,health_status";

export function getFlows(wabaId, options = {}) {
  return callGraphApi(
    `/${encodeURIComponent(wabaId)}/flows${queryString({
      fields: options.fields || FLOW_FIELDS,
      limit: options.limit,
      after: options.after,
      before: options.before,
    })}`,
    options,
  );
}

export function getFlow(flowId, options = {}) {
  return callGraphApi(
    `/${encodeURIComponent(flowId)}${queryString({
      fields: options.fields || FLOW_FIELDS,
    })}`,
    options,
  );
}

export function getFlowAssets(flowId, options = {}) {
  return callGraphApi(`/${encodeURIComponent(flowId)}/assets`, options);
}

/** Download a Flow asset (the Flows API returns a short-lived URL). */
export function getFlowAsset(url, options = {}) {
  return callGraphApi(url, options);
}

export function createFlow(wabaId, flow, options = {}) {
  return callGraphApi(`/${encodeURIComponent(wabaId)}/flows`, {
    ...options,
    method: "POST",
    body: flow,
  });
}

export function updateFlow(flowId, updates, options = {}) {
  return callGraphApi(`/${encodeURIComponent(flowId)}`, {
    ...options,
    method: "POST",
    body: updates,
  });
}

/**
 * Upload/update a Flow's JSON asset. The Flows API requires multipart/form-data;
 * the file must be named `flow.json`.
 */
export function uploadFlowAsset(flowId, flowJson, options = {}) {
  const text =
    typeof flowJson === "string" ? flowJson : JSON.stringify(flowJson ?? {});
  const formData = new FormData();
  formData.append("name", "flow.json");
  formData.append("asset_type", "FLOW_JSON");
  formData.append(
    "file",
    new Blob([text], { type: "application/json" }),
    "flow.json",
  );

  return callGraphApi(`/${encodeURIComponent(flowId)}/assets`, {
    ...options,
    method: "POST",
    formData,
  });
}

export function publishFlow(flowId, options = {}) {
  return callGraphApi(`/${encodeURIComponent(flowId)}/publish`, {
    ...options,
    method: "POST",
  });
}

export function deprecateFlow(flowId, options = {}) {
  return callGraphApi(`/${encodeURIComponent(flowId)}/deprecate`, {
    ...options,
    method: "POST",
  });
}

export function deleteFlow(flowId, options = {}) {
  return callGraphApi(`/${encodeURIComponent(flowId)}`, {
    ...options,
    method: "DELETE",
  });
}

/**
 * Media metadata (including a short-lived download URL). Cloud API media ids
 * expire, so callers must handle a 404 here.
 */
export function getMedia(mediaId, options = {}) {
  const query = options.phoneNumberId
    ? `?phone_number_id=${encodeURIComponent(options.phoneNumberId)}`
    : "";
  return callGraphApi(`/${encodeURIComponent(mediaId)}${query}`, options);
}
