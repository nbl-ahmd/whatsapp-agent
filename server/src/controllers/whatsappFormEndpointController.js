import { prisma } from "../db/prisma.js";
import { logger } from "../lib/logger.js";
import { nextFormScreen } from "../services/forms/live.js";
import { mayAskForForms } from "../services/settings/index.js";
import { openRequest, sealAnswer } from "../services/whatsapp/flow-crypto.js";
import { flowPrivateKey } from "../services/whatsapp/flow-keys.js";

/**
 * POST /api/webhooks/whatsapp/forms/:accountId - a form asks for its next screen.
 *
 * The status codes are Meta's: 432 for a bad signature, 421 when we cannot read the
 * request (WhatsApp then fetches our key again), 427 when the form is no longer valid.
 */
export async function answerForm(req, res) {
  const account = await prisma.whatsAppAccount.findUnique({
    where: { id: req.params.accountId },
    include: { organization: { include: { credentialSettings: true } } },
  });
  const privateKey = flowPrivateKey(account);
  if (!privateKey) return res.sendStatus(404);

  const rawBody = req.rawBody ? req.rawBody.toString("utf8") : "";
  if (!mayAskForForms({ account, rawBody, signature: req.get("x-hub-signature-256") ?? null })) {
    logger.warn("Rejected a form request", { accountId: account.id });
    return res.sendStatus(432);
  }

  let opened;
  try {
    opened = openRequest(req.body, privateKey);
  } catch (error) {
    logger.warn("A form request could not be read", { accountId: account.id, error: error.message });
    return res.sendStatus(421);
  }

  const { status, answer } = await nextFormScreen({ organizationId: account.organizationId, request: opened.request });
  return res.status(status).type("text/plain").send(sealAnswer(answer, opened));
}
