import { env } from "../../config/env.js";
import { ExternalServiceError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { unreachable } from "../../lib/unreachable.js";

/**
 * Outgoing email to business users. Resend is the only provider; swapping it means
 * changing this file alone. A development machine without a key prints the
 * email instead of sending it. Production never prints one: it holds a secret
 * link.
 */

const RESEND_URL = "https://api.resend.com/emails";

const configured = () => Boolean(env.email.resendApiKey && env.email.from);

export const emailEnabled = () => configured() || !env.isProduction;

/** Never taken from the request: a forged Host header must not aim a link. */
export function appUrl() {
  const origin = env.frontendUrl
    .split(",")
    .map((value) => value.trim())
    .find((value) => value && !value.includes("*"));
  if (!origin) throw new Error("FRONTEND_URL needs a full address for email links");
  return origin.replace(/\/+$/, "");
}

/**
 * @param {string|string[]} to At most 50 addresses, and each one sees the others.
 * @param {string} [idempotencyKey] Resend sends one email per key for 24 hours,
 *   so a retry is safe even when the first attempt got no answer.
 */
export async function sendEmail({ to, subject, text, idempotencyKey = null }) {
  if (!configured()) {
    if (env.isProduction) throw new ExternalServiceError("Email is not configured");
    console.log(`\n--- Email to ${to}: ${subject}\n${text}\n---\n`);
    return;
  }
  const response = await fetch(RESEND_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.email.resendApiKey}`,
      "content-type": "application/json",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: JSON.stringify({ from: env.email.from, to: [to].flat(), subject, text }),
    signal: AbortSignal.timeout(15_000),
  }).catch((error) => {
    throw unreachable("the email service", error);
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    logger.error("Resend refused an email", { status: response.status, reason: body?.message });
    throw new ExternalServiceError("The email could not be sent. Try again later, or write to us.");
  }
}
