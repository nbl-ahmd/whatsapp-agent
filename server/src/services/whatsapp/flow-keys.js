import { prisma } from "../../db/prisma.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto.js";
import { isBlockedNumber } from "./blocked.js";
import { resolveMetaAccountContext } from "./context.js";
import { newKeyPair, publicKeyOf } from "./flow-crypto.js";
import { setFlowPublicKey } from "./meta-client.js";

/**
 * The key pair WhatsApp uses to talk to our form endpoint. One per WhatsApp account,
 * because a form belongs to the account and any of its numbers may send it.
 */

export const flowPrivateKey = (account) => (account?.flowPrivateKey ? decryptSecret(account.flowPrivateKey) : null);

/** Make the pair if there is none, and give Meta the public half for every number. */
export async function ensureFlowKeys({ organizationId, phoneNumberId }) {
  const context = await resolveMetaAccountContext({ organizationId, phoneNumberId });
  const { id } = context.account;
  if (!context.account.flowPrivateKey) {
    // Two requests at once must end up with the same pair.
    await prisma.whatsAppAccount.updateMany({
      where: { id, organizationId, flowPrivateKey: null },
      data: { flowPrivateKey: encryptSecret(await newKeyPair()) },
    });
  }
  const account = await prisma.whatsAppAccount.findFirstOrThrow({
    where: { id, organizationId },
    include: { phoneNumbers: true },
  });
  const publicKey = publicKeyOf(flowPrivateKey(account));
  for (const number of account.phoneNumbers) {
    if (number.providerMode !== "meta" || isBlockedNumber(number)) continue;
    await setFlowPublicKey(number.phoneNumberId, publicKey, context.requestOptions);
  }
  return account.id;
}
