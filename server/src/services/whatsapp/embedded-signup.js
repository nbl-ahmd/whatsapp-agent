import { isUniqueConstraintError, prisma } from "../../db/prisma.js";
import { env } from "../../config/env.js";
import { recordAudit } from "../../lib/audit.js";
import { encryptSecret } from "../../lib/crypto.js";
import { ConflictError, ForbiddenError, ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { asString } from "../../lib/validate.js";
import { PROVIDER_MODE } from "../messages/outbound.js";
import { CONNECTION_METHOD } from "../settings/index.js";
import { assertRoomForNumber, normalizePhoneStatus, serializePhoneNumber } from "./accounts.js";
import { isBlockedNumber } from "./blocked.js";
import { runWhatsAppDiagnostics, subscribeWaba } from "./diagnostics.js";
import { watchTokenExpiry } from "./lifecycle.js";
import { exchangeSignupCode, getPhoneNumber } from "./service.js";
import { findTokenAccounts } from "./token-accounts.js";

/**
 * Embedded Signup: a customer connects WhatsApp in Meta's popup, through our app.
 *
 * The popup gives the browser a one-time code and some ids. Only the code is
 * proof. The ids are hints, used to choose among what the exchanged token opens.
 */

const NUMBER_FIELDS = "id,display_phone_number,verified_name,quality_rating,status,platform_type,is_on_biz_app";

const TAKEN = "That WhatsApp number is connected to another organization";

const isReady = () => Boolean(env.meta.appId && env.meta.appSecret && env.meta.embeddedSignupConfigId);

const isOpenTo = (user) => isReady() && (env.meta.embeddedSignupOpen || user?.isOperator === true);

export function getSignupSetup({ user = null } = {}) {
  if (!isOpenTo(user)) return { available: false };
  return {
    available: true,
    appId: env.meta.appId,
    configId: env.meta.embeddedSignupConfigId,
    graphApiVersion: env.meta.graphApiVersion,
    coexistence: env.meta.coexistence,
  };
}

async function exchange(code) {
  try {
    return await exchangeSignupCode({ appId: env.meta.appId, appSecret: env.meta.appSecret, code });
  } catch (error) {
    if (!(error.details?.status >= 400 && error.details.status < 500)) throw error;
    // Codes work once and only for minutes, so this is nearly always a late or repeated one.
    throw new ValidationError(`Meta did not accept this sign-up. Open the Meta window again. ${error.message}`);
  }
}

/** The one number to connect, chosen only from what the token really opens. */
function choose(accounts, { phoneNumberId, wabaId }) {
  const numbers = accounts
    .filter((account) => !wabaId || String(account.id) === wabaId)
    .flatMap((account) => account.numbers.map((number) => ({ account, id: String(number.id) })))
    .filter(({ id }) => !phoneNumberId || id === phoneNumberId);
  if (numbers.length === 1) return numbers[0];
  if (numbers.length > 1) {
    throw new ValidationError("You shared several numbers. Open the Meta window again and choose one.");
  }
  throw new ValidationError(
    phoneNumberId || wabaId
      ? "Meta did not give us access to that number. Open the Meta window again and finish every step."
      : "No WhatsApp number was shared. Open the Meta window again and add one.",
  );
}

/** Save the account and its number together, or neither. */
async function save({ organizationId, account, number, token }) {
  const accountData = {
    name: (account.name || number.verified_name || `WhatsApp ${number.display_phone_number}`).slice(0, 120),
    accessToken: encryptSecret(token.access_token),
    tokenExpiresAt: token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000) : null,
    connectionMethod: CONNECTION_METHOD.EMBEDDED_SIGNUP,
    // Left from the business's own app, if it was connected that way before.
    appSecret: null,
    webhookVerifyToken: null,
    status: "ACTIVE",
  };
  const phoneNumberId = String(number.id);

  try {
    return await prisma.$transaction(async (tx) => {
      const wabaId = String(account.id);
      const saved = await tx.whatsAppAccount.upsert({
        where: { organizationId_wabaId: { organizationId, wabaId } },
        update: accountData,
        create: { ...accountData, organizationId, wabaId },
      });
      const numberData = {
        whatsappAccountId: saved.id,
        displayPhoneNumber: number.display_phone_number,
        verifiedName: number.verified_name?.slice(0, 120) ?? null,
        qualityRating: number.quality_rating ?? null,
        providerMode: PROVIDER_MODE.META,
        status: normalizePhoneStatus(number.status),
        onBusinessApp: Boolean(number.is_on_biz_app),
        // A new sign-up may ask Meta for both again.
        contactsRequestedAt: null,
        historyRequestedAt: null,
      };
      const { count } = await tx.whatsAppPhoneNumber.updateMany({
        where: { phoneNumberId, organizationId },
        data: numberData,
      });
      if (!count) await tx.whatsAppPhoneNumber.create({ data: { ...numberData, organizationId, phoneNumberId } });
      return tx.whatsAppPhoneNumber.findUniqueOrThrow({
        where: { phoneNumberId },
        include: { whatsappAccount: true },
      });
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ConflictError(TAKEN);
    throw error;
  }
}

/**
 * Finish a sign-up. Everything that can refuse runs before anything is saved. After
 * that the connection is kept, because the code cannot be used again: a step that
 * fails is reported and can be retried from the Connection page.
 */
export async function connectFromSignup({
  organizationId,
  code,
  phoneNumberId = null,
  wabaId = null,
  callbackUrl = null,
  user = null,
  req = null,
}) {
  if (!isOpenTo(user)) throw new ForbiddenError("Connecting through Meta's window is not available yet");
  const signupCode = asString(code, "code", { required: true, max: 4096 });
  const hints = {
    phoneNumberId: asString(phoneNumberId, "phoneNumberId", { max: 64 }),
    wabaId: asString(wabaId, "wabaId", { max: 64 }),
  };

  const token = await exchange(signupCode);
  const options = {
    accessToken: token.access_token,
    baseUrl: env.meta.graphApiBaseUrl,
    version: env.meta.graphApiVersion,
  };
  const { accounts, problem } = await findTokenAccounts({
    token: token.access_token,
    appSecret: env.meta.appSecret,
    options,
  });
  if (problem) {
    logger.warn("Embedded Signup token is not usable", { organizationId, problem });
    throw new ValidationError(
      "Meta did not give us everything we need. Open the Meta window again and keep every permission switched on.",
    );
  }

  const chosen = choose(accounts, hints);
  const number = await getPhoneNumber(chosen.id, { ...options, fields: NUMBER_FIELDS });
  if (!number?.display_phone_number) throw new ValidationError("Meta did not return that phone number. Try again.");

  // Without the owner's own replies from that app, the AI would talk over them.
  if (number.is_on_biz_app && !env.meta.coexistence) {
    throw new ValidationError(
      "This number is still used in the WhatsApp Business app, which we do not support yet. Use a different number.",
    );
  }
  if (isBlockedNumber({ displayPhoneNumber: number.display_phone_number })) {
    throw new ValidationError("This number is blocked on this server");
  }
  const existing = await prisma.whatsAppPhoneNumber.findUnique({ where: { phoneNumberId: chosen.id } });
  if (existing && existing.organizationId !== organizationId) throw new ConflictError(TAKEN);
  if (!existing || existing.status === "DISCONNECTED" || existing.providerMode === PROVIDER_MODE.SIMULATOR) {
    await assertRoomForNumber(organizationId, PROVIDER_MODE.META);
  }

  const record = await save({ organizationId, account: chosen.account, number, token });
  await recordAudit({
    organizationId,
    action: "whatsapp.embedded_signup.connected",
    entityType: "WhatsAppPhoneNumber",
    entityId: record.id,
    metadata: { phoneNumberId: chosen.id, wabaId: record.whatsappAccount.wabaId },
    req,
  });

  await watchTokenExpiry(record.whatsappAccount);

  const subscribed = await subscribeWaba({ organizationId, phoneNumberId: record.id, req }).then(
    (result) => result.ok,
    (error) => {
      logger.warn("Could not subscribe after Embedded Signup", { organizationId, error: error.message });
      return false;
    },
  );
  const diagnostics = await runWhatsAppDiagnostics({ organizationId, phoneNumberId: record.id, callbackUrl }).catch(
    (error) => {
      logger.warn("Could not check the connection after Embedded Signup", { organizationId, error: error.message });
      return null;
    },
  );

  return {
    phoneNumber: serializePhoneNumber(record),
    subscribed,
    // A new number still needs the PIN its owner chooses (POST /numbers/:id/activate).
    needsActivation: !record.onBusinessApp && record.status !== "CONNECTED",
    diagnostics,
  };
}
