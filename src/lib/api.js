/**
 * Centralized frontend API client.
 *
 * All backend calls go through this module using NEXT_PUBLIC_API_URL, so the
 * backend URL is never hardcoded across components. Successful responses are
 * unwrapped from the `{ data }` envelope; errors become ApiError.
 *
 * The bearer token comes from the session store. Nothing here ever sends an
 * organization id: the backend takes tenant identity from the token.
 */

import { clearSession, getToken } from "./session";

export const API_URL = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000"
).replace(/\/+$/, "");

export function apiUrl(path = "") {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${API_URL}${suffix}`;
}

export class ApiError extends Error {
  constructor(message, { status, code, details } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * A network/CORS failure has no HTTP status. Customers get plain words; the
 * likely setup mistake goes to the console for whoever deployed this.
 */
function networkError() {
  console.warn(
    `Cannot reach the API at ${API_URL}. If this persists, check NEXT_PUBLIC_API_URL on the frontend and FRONTEND_URL on the backend.`,
  );
  return new ApiError("Can't reach the server. Check your internet connection and try again in a minute.", {
    status: 0,
    code: "NETWORK_ERROR",
  });
}

/** The server was unreachable or broken, so the request itself may be fine. */
export function isTemporary(error) {
  return error instanceof ApiError && (!error.status || error.status === 429 || error.status >= 500);
}

/**
 * @param {string} path e.g. "/api/conversations"
 * @param {{ method?: string, body?: unknown, headers?: Record<string,string>, auth?: boolean }} [options]
 */
export async function apiFetch(path, { method = "GET", body, headers, auth = true, ...rest } = {}) {
  const token = auth ? getToken() : null;
  const isFile = body instanceof Blob; // sent as it is, under its own type

  let response;
  try {
    response = await fetch(apiUrl(path), {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": isFile ? body.type : "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined || isFile ? body : JSON.stringify(body),
      ...rest,
    });
  } catch {
    throw networkError();
  }

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!response.ok) {
    // An expired or revoked token must not leave a signed-in-looking shell behind.
    if (response.status === 401) clearSession();

    const busy = response.status >= 502 ? "The server is busy or restarting. Try again in a minute." : `Request failed (${response.status})`;
    throw new ApiError(data?.error?.message || busy, {
      status: response.status,
      code: data?.error?.code,
      details: data?.error?.details,
    });
  }

  return data && typeof data === "object" && "data" in data ? data.data : data;
}

/**
 * Fetch a binary response (inbound WhatsApp media). Uses the same bearer token
 * as JSON calls, so media can stay behind authentication without exposing the
 * Meta access token.
 *
 * @param {string} path
 * @returns {Promise<Blob>}
 */
export async function apiBlob(path) {
  const token = getToken();
  let response;
  try {
    response = await fetch(apiUrl(path), {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  } catch {
    throw networkError();
  }

  if (!response.ok) {
    if (response.status === 401) clearSession();

    let message = `Request failed (${response.status})`;
    try {
      const data = await response.json();
      message = data?.error?.message || message;
    } catch {
      /* the body may not be JSON (e.g. a stream error) */
    }
    throw new ApiError(message, { status: response.status });
  }

  return response.blob();
}

export const api = {
  get: (path, options) => apiFetch(path, { ...options, method: "GET" }),
  post: (path, body, options) => apiFetch(path, { ...options, method: "POST", body }),
  patch: (path, body, options) => apiFetch(path, { ...options, method: "PATCH", body }),
  del: (path, options) => apiFetch(path, { ...options, method: "DELETE" }),
  blob: (path) => apiBlob(path),
};
