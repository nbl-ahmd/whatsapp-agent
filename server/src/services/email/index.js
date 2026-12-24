import { env } from "../../config/env.js";
import { ExternalServiceError } from "../../lib/errors.js";

/**
 * Outgoing account email. Resend is the only provider; swapping it means
 * changing this file alone. A development machine without a key prints the
 * email instead of sending it. Production never prints one: it holds a secret
 * link.
 */

const RESEND_URL = "https://api.resend.com/emails";

const configured = () => Boolean(env.email.resendApiKey && env.email.from);

export const emailEnabled = () => configured() || !env.isProduction;

export async function sendEmail({ to, subject, text }) {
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
    },
    body: JSON.stringify({ from: env.email.from, to: [to], subject, text }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ExternalServiceError(`Resend refused the email (${response.status}): ${body?.message ?? "no reason given"}`);
  }
}
