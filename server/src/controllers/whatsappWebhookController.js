import { logger } from "../lib/logger.js";
import { authorizeAccountNews, authorizeWhatsAppDelivery, listWebhookVerifyTokens } from "../services/settings/index.js";
import { handleWhatsAppWebhook, withoutNumbers } from "../services/webhooks/process.js";
import { extractAccountChanges } from "../services/webhooks/normalize.js";
import { verifyChallenge } from "../services/webhooks/verify.js";

/**
 * GET /api/webhooks/whatsapp - Meta verification handshake.
 *
 * The verify token can come from the environment, the organization's BYOK
 * settings, or an account token pasted on the WhatsApp page.
 */
export async function verifyWebhook(req, res) {
  const expectedTokens = await listWebhookVerifyTokens();

  const result = verifyChallenge({
    mode: req.query["hub.mode"],
    token: req.query["hub.verify_token"],
    challenge: req.query["hub.challenge"],
    expectedTokens,
  });

  if (!result.ok) {
    logger.warn("Webhook verification failed", { reason: result.reason });
    return res.status(403).send("Forbidden");
  }

  return res.status(200).type("text/plain").send(result.challenge);
}

/** Phone number ids named by a webhook payload, used to pick the app secret. */
export function extractPhoneNumberIds(payload) {
  const ids = new Set();
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const id = change?.value?.metadata?.phone_number_id;
      if (id) ids.add(String(id));
    }
  }
  return [...ids];
}

/**
 * POST /api/webhooks/whatsapp - receive events. In production every payload must
 * be signed. A processing failure answers 500 so Meta redelivers it; processing
 * is idempotent.
 */
export async function receiveWebhook(req, res) {
  const rawBody = req.rawBody ? req.rawBody.toString("utf8") : JSON.stringify(req.body ?? {});
  const signature = req.get("x-hub-signature-256") ?? null;
  let payload = req.body;

  if (!payload || typeof payload !== "object") {
    return res.status(400).json({ error: "invalid JSON body" });
  }

  // The payload only names the numbers; the signature decides which to believe.
  const phoneNumberIds = extractPhoneNumberIds(payload);
  const delivery = await authorizeWhatsAppDelivery({ rawBody, signature, phoneNumberIds });
  if (!delivery.ok) {
    // Says whose app secret to check. Anyone can send this, so only what looks like an id.
    const numbers = phoneNumberIds.filter((id) => /^\d{5,20}$/.test(id)).slice(0, 5);
    logger.warn("Rejected webhook", { reason: delivery.reason, phoneNumberIds: numbers });
    return res.status(401).json({ error: delivery.reason });
  }
  if (delivery.untrusted.size > 0) {
    logger.warn("Dropped webhook changes for numbers this signature does not cover");
    payload = withoutNumbers(payload, delivery.untrusted);
  }

  const accounts = await authorizeAccountNews({
    rawBody,
    signature,
    wabaIds: extractAccountChanges(payload).map((change) => change.wabaId),
  });

  const headers = {
    "content-type": req.get("content-type"),
    "x-hub-signature-256": signature,
    "user-agent": req.get("user-agent"),
  };

  try {
    const result = await handleWhatsAppWebhook({ rawBody, payload, headers, accounts });
    if (result.errors.length > 0) return res.status(500).json({ error: "processing_failed" });
    return res.status(200).json({ received: true, ...result });
  } catch (error) {
    logger.error("Webhook processing failed", { error: error?.message });
    return res.status(500).json({ error: "processing_failed" });
  }
}
