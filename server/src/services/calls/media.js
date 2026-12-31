import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { ExternalServiceError } from "../../lib/errors.js";

/** Client for our own media service, which carries the sound of a call. */

export const mediaConfigured = () => Boolean(env.calls.mediaUrl && env.calls.mediaSecret);

/** Every minute is paid with our key, so the operator chooses who may have calls. */
export async function callsAllowed(organizationId) {
  const organization = await prisma.organization.findUnique({ where: { id: organizationId }, select: { settings: true } });
  return organization?.settings?.callsAllowed === true;
}

async function request(method, path, { body, timeoutMs = 5_000 } = {}) {
  let response;
  try {
    response = await fetch(`${env.calls.mediaUrl.replace(/\/$/, "")}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${env.calls.mediaSecret}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ExternalServiceError(`The media service could not be reached: ${error.message}`);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ExternalServiceError(`Media service: ${data.error ?? response.status}`, { status: response.status });
  return data;
}

const pathFor = (callId) => `/calls/${encodeURIComponent(callId)}`;

export const media = {
  /** @returns {Promise<{ sdp: string }>} our side's SDP answer */
  open: ({ callId, sdp, brief }) => request("POST", "/calls", { body: { callId, sdp, brief }, timeoutMs: 15_000 }),
  waitConnected: (callId) => request("POST", `${pathFor(callId)}/connected`, { timeoutMs: 12_000 }),
  start: (callId) => request("POST", `${pathFor(callId)}/start`),
  async close(callId) {
    if (!mediaConfigured()) return;
    try {
      await request("DELETE", pathFor(callId));
    } catch (error) {
      if (error.details?.status !== 404) throw error;
    }
  },
};
