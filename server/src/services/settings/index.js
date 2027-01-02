import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { decryptSecret, encryptSecret, isEncrypted } from "../../lib/crypto.js";
import { ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { assertPublicUrl } from "../../lib/publicUrl.js";
import { asEnum, asString } from "../../lib/validate.js";
import { canUseModel } from "../ai/models.js";
import { verifySignature } from "../webhooks/verify.js";

/**
 * Organization-level BYOK settings.
 *
 * Secrets are encrypted with the server ENCRYPTION_KEY and are never returned
 * to a client: the API only reports whether a value is stored and where the
 * effective value came from ("settings", "env" or "none").
 *
 * Environment variables hold the platform's own keys. Anyone can sign up, so
 * using them for everyone would run strangers on the operator's Meta token and
 * AI account. Only the operator grants them: "managed" gets both, and
 * "ai_included" gets the AI but always brings its own Meta app.
 */

export const ACCOUNT_TYPE = Object.freeze({ BYOK: "byok", AI_INCLUDED: "ai_included", MANAGED: "managed" });

export const AI_PROVIDERS = Object.freeze(["mock", "openai"]);

/** How a WhatsApp account was connected, which decides whose Meta app it belongs to. */
export const CONNECTION_METHOD = Object.freeze({ MANUAL: "manual", EMBEDDED_SIGNUP: "embedded_signup" });

const DEFAULT_GRAPH_URL = "https://graph.facebook.com";
const DEFAULT_AI_URL = "https://api.openai.com/v1";
const DEFAULT_AI_MODEL = "gpt-6-luna";
// Works with free Google keys as well as paid ones.
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const NO_KEYS = Object.freeze({});

const META_SECRET_FIELDS = ["metaAppSecret", "metaVerifyToken", "metaAccessToken"];

function safeDecrypt(value, field) {
  if (!value) return null;
  try {
    return decryptSecret(value);
  } catch (error) {
    // A wrong/rotated ENCRYPTION_KEY must not take the whole API down.
    logger.warn("Stored credential could not be decrypted", { field, error: error.message });
    return null;
  }
}

function source(stored, fallback) {
  if (stored) return "settings";
  return fallback ? "env" : "none";
}

function buildMetaConfig(row, managed) {
  const platform = managed ? env.meta : NO_KEYS;
  const storedSecret = row?.metaAppSecret ? safeDecrypt(row.metaAppSecret, "metaAppSecret") : null;
  const storedVerify = row?.metaVerifyToken
    ? safeDecrypt(row.metaVerifyToken, "metaVerifyToken")
    : null;
  const storedToken = row?.metaAccessToken
    ? safeDecrypt(row.metaAccessToken, "metaAccessToken")
    : null;

  return {
    appSecret: storedSecret || platform.appSecret || null,
    verifyToken: storedVerify || platform.verifyToken || null,
    accessToken: storedToken || platform.accessToken || null,
    graphApiVersion: row?.metaGraphApiVersion || env.meta.graphApiVersion,
    // The platform's token only ever goes to the platform's address.
    graphApiBaseUrl:
      (storedToken && !env.isProduction && row?.metaGraphApiBaseUrl) ||
      env.meta.graphApiBaseUrl ||
      DEFAULT_GRAPH_URL,
    source: {
      appSecret: source(storedSecret, platform.appSecret),
      verifyToken: source(storedVerify, platform.verifyToken),
      accessToken: source(storedToken, platform.accessToken),
      graphApiVersion: row?.metaGraphApiVersion ? "settings" : "env",
      graphApiBaseUrl: row?.metaGraphApiBaseUrl ? "settings" : "env",
    },
    stored: {
      appSecret: Boolean(row?.metaAppSecret),
      verifyToken: Boolean(row?.metaVerifyToken),
      accessToken: Boolean(row?.metaAccessToken),
    },
  };
}

function buildAiConfig(row, included) {
  const storedKey = row?.aiApiKey ? safeDecrypt(row.aiApiKey, "aiApiKey") : null;
  // A tenant's own key never goes to the platform's address either.
  const platform = included && !storedKey ? env.ai : NO_KEYS;
  const apiKey = storedKey || platform.apiKey || null;
  // The platform's key only ever goes to the platform's address, and with the
  // platform's model: a tenant's leftover choice could fail there or cost more.
  const usesPlatformKey = !storedKey && Boolean(apiKey);
  const own = usesPlatformKey ? null : row;
  const baseUrl = own?.aiBaseUrl || platform.baseUrl || DEFAULT_AI_URL;
  const defaultModel = baseUrl.includes("generativelanguage.googleapis.com") ? DEFAULT_GEMINI_MODEL : DEFAULT_AI_MODEL;
  const ownModel = own?.aiModel && canUseModel(own.aiModel, baseUrl) ? own.aiModel : null;
  const provider = own?.aiProvider || platform.provider || (apiKey ? "openai" : "mock");

  return {
    provider,
    apiKey,
    /** False means a real customer must not get an AI reply yet. */
    ready: provider === "openai" && Boolean(apiKey),
    baseUrl,
    model: ownModel || platform.model || defaultModel,
    /** True means an agent's own model choice is ignored. */
    modelFixed: usesPlatformKey,
    source: {
      provider: own?.aiProvider ? "settings" : "env",
      apiKey: source(storedKey, platform.apiKey),
      baseUrl: own?.aiBaseUrl ? "settings" : "env",
      model: ownModel ? "settings" : "env",
    },
    stored: {
      provider: Boolean(row?.aiProvider),
      apiKey: Boolean(row?.aiApiKey),
      baseUrl: Boolean(row?.aiBaseUrl),
      model: Boolean(row?.aiModel),
    },
  };
}

function buildInstagramConfig(row, managed) {
  const own = {
    appId: row?.instagramAppId || null,
    appSecret: row?.instagramAppSecret ? safeDecrypt(row.instagramAppSecret, "instagramAppSecret") : null,
    configId: row?.instagramConfigId || null,
  };
  const hasOwn = Boolean(own.appId && own.appSecret && own.configId);
  const { appId, appSecret, configId } = managed ? env.instagram : NO_KEYS;
  // All three belong to one Meta app, so they are never mixed.
  const app = hasOwn ? own : { appId, appSecret, configId };
  return {
    ...app,
    configured: Boolean(app.appId && app.appSecret && app.configId),
    source: hasOwn ? "settings" : app.appId ? "env" : "none",
  };
}

async function getRow(organizationId) {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { accountType: true, credentialSettings: true },
  });
  const accountType = organization?.accountType ?? ACCOUNT_TYPE.BYOK;
  const managed = accountType === ACCOUNT_TYPE.MANAGED;
  return {
    row: organization?.credentialSettings ?? null,
    accountType,
    managed,
    aiIncluded: managed || accountType === ACCOUNT_TYPE.AI_INCLUDED,
  };
}

/** Effective Meta configuration: the organization's own, or the platform's when managed. */
export async function getMetaConfig({ organizationId }) {
  const { row, managed } = await getRow(organizationId);
  return buildMetaConfig(row, managed);
}

/**
 * Effective Meta configuration for one WhatsApp account. An account from Embedded
 * Signup lives in our app, whatever keys the organization has of its own.
 */
export async function getAccountMetaConfig({ organizationId, account }) {
  if (account?.connectionMethod !== CONNECTION_METHOD.EMBEDDED_SIGNUP) return getMetaConfig({ organizationId });
  const platform = buildMetaConfig(null, true);
  const accessToken = account.accessToken ? safeDecrypt(account.accessToken, "accessToken") : null;
  return {
    ...platform,
    // Never our own token: it opens other businesses too.
    accessToken,
    source: { ...platform.source, accessToken: accessToken ? CONNECTION_METHOD.EMBEDDED_SIGNUP : "none" },
  };
}

/** Effective AI configuration: the organization's own, or the platform's when it is included. */
export async function getAiConfig({ organizationId }) {
  const { row, aiIncluded } = await getRow(organizationId);
  // The business is named so that what our key costs can be written down.
  return { ...buildAiConfig(row, aiIncluded), organizationId };
}

/** The Meta app this organization connects Instagram through. */
export async function getInstagramConfig({ organizationId }) {
  const { row, managed } = await getRow(organizationId);
  return buildInstagramConfig(row, managed);
}

/** Safe representation for the Settings page: flags and non-secrets only. */
export async function getCredentialSettings({ organizationId }) {
  const { row, accountType, managed, aiIncluded } = await getRow(organizationId);
  const meta = buildMetaConfig(row, managed);
  const ai = buildAiConfig(row, aiIncluded);
  const instagram = buildInstagramConfig(row, managed);

  return {
    accountType,
    instagram: {
      configured: instagram.configured,
      source: instagram.source,
      // App and configuration ids are public: they appear in the login URL.
      appId: row?.instagramAppId ?? "",
      configId: row?.instagramConfigId ?? "",
      stored: {
        appSecret: Boolean(row?.instagramAppSecret),
        verifyToken: Boolean(row?.instagramVerifyToken),
      },
    },
    meta: {
      appSecretConfigured: Boolean(meta.appSecret),
      verifyTokenConfigured: Boolean(meta.verifyToken),
      accessTokenConfigured: Boolean(meta.accessToken),
      graphApiVersion: meta.graphApiVersion,
      graphApiBaseUrl: meta.graphApiBaseUrl,
      stored: meta.stored,
      source: meta.source,
    },
    ai: {
      provider: ai.provider,
      ready: ai.ready,
      apiKeyConfigured: Boolean(ai.apiKey),
      baseUrl: ai.baseUrl,
      model: ai.model,
      stored: ai.stored,
      source: ai.source,
    },
    server: {
      encryptionKeyConfigured: Boolean(env.encryptionKey),
      envFallbackInUse: managed,
    },
  };
}

function secretValue(value, field, { required = false } = {}) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;

  const text = asString(value, field, { required, max: 4096 });
  if (!text) return null;
  // Never double-encrypt a value that already carries the ciphertext prefix.
  return isEncrypted(text) ? text : encryptSecret(text);
}

function plainValue(value, field, { max = 300 } = {}) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return asString(value, field, { max });
}

function httpUrl(value, field) {
  const text = plainValue(value, field, { max: 300 });
  if (!text) return text;
  try {
    const url = new URL(text);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("protocol");
  } catch {
    throw new ValidationError(`${field} must be an http(s) URL`);
  }
  return text.replace(/\/+$/, "");
}

/**
 * Update BYOK settings. Secrets are tri-state: omitted keeps the stored value,
 * an empty string clears it, any value replaces it.
 */
export async function updateCredentialSettings({ organizationId, data = {}, req = null }) {
  const instagram = data?.instagram ?? {};
  const meta = data?.meta ?? {};
  const ai = data?.ai ?? {};

  const values = {
    metaAppSecret: secretValue(meta.appSecret, "meta.appSecret"),
    metaVerifyToken: secretValue(meta.verifyToken, "meta.verifyToken"),
    metaAccessToken: secretValue(meta.accessToken, "meta.accessToken"),
    metaGraphApiVersion: plainValue(meta.graphApiVersion, "meta.graphApiVersion", { max: 20 }),
    metaGraphApiBaseUrl: httpUrl(meta.graphApiBaseUrl, "meta.graphApiBaseUrl"),

    instagramAppId: plainValue(instagram.appId, "instagram.appId", { max: 64 }),
    instagramAppSecret: secretValue(instagram.appSecret, "instagram.appSecret"),
    instagramConfigId: plainValue(instagram.configId, "instagram.configId", { max: 64 }),
    instagramVerifyToken: secretValue(instagram.verifyToken, "instagram.verifyToken"),

    aiProvider:
      ai.provider === undefined
        ? undefined
        : asEnum(ai.provider, "ai.provider", AI_PROVIDERS, { fallback: null }),
    aiApiKey: secretValue(ai.apiKey, "ai.apiKey"),
    aiBaseUrl: httpUrl(ai.baseUrl, "ai.baseUrl"),
    aiModel: plainValue(ai.model, "ai.model", { max: 120 }),
  };

  if (values.aiBaseUrl) await assertPublicUrl(values.aiBaseUrl, "ai.baseUrl");

  const update = Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  );

  if (Object.keys(update).length === 0) {
    throw new ValidationError("No settings to update");
  }

  const row = await prisma.organizationSettings.upsert({
    where: { organizationId },
    update,
    create: { organizationId, ...update },
  });

  await recordAudit({
    organizationId,
    action: "organization.credentials_updated",
    entityType: "OrganizationSettings",
    entityId: row.organizationId,
    metadata: {
      fields: Object.keys(update),
      cleared: Object.entries(update)
        .filter(([, value]) => value === null)
        .map(([key]) => key),
    },
    req,
  });

  return getCredentialSettings({ organizationId });
}

/**
 * Every verify token the webhook handshake should accept: env, organization
 * settings and account-level tokens pasted on the WhatsApp page.
 */
export async function listWebhookVerifyTokens() {
  const tokens = new Set();
  if (env.meta.verifyToken) tokens.add(env.meta.verifyToken);

  const [settingsRows, accountRows] = await Promise.all([
    prisma.organizationSettings.findMany({
      where: { metaVerifyToken: { not: null } },
      select: { metaVerifyToken: true },
    }),
    prisma.whatsAppAccount.findMany({
      where: { webhookVerifyToken: { not: null } },
      select: { webhookVerifyToken: true },
    }),
  ]);

  for (const row of settingsRows) {
    const value = safeDecrypt(row.metaVerifyToken, "metaVerifyToken");
    if (value) tokens.add(value);
  }
  for (const row of accountRows) {
    const value = safeDecrypt(row.webhookVerifyToken, "webhookVerifyToken");
    if (value) tokens.add(value);
  }

  return [...tokens];
}

/** App secrets that may sign deliveries about one account. */
function secretsFor(account, organization) {
  // Our own secret speaks only for accounts that were connected through our app.
  if (account?.connectionMethod === CONNECTION_METHOD.EMBEDDED_SIGNUP) return [env.meta.appSecret].filter(Boolean);
  const { appSecret } = buildMetaConfig(
    organization.credentialSettings,
    organization.accountType === ACCOUNT_TYPE.MANAGED,
  );
  return [account?.appSecret ? safeDecrypt(account.appSecret, "appSecret") : null, appSecret].filter(Boolean);
}

/**
 * The accounts this signature may speak for, out of those a delivery names. There is
 * no phone number in such news, so without this one tenant could report another as
 * disconnected. Two tenants can hold the same account; each is judged by its own secret.
 */
export async function authorizeAccountNews({ rawBody, signature, wabaIds = [] }) {
  if (wabaIds.length === 0) return [];
  const accounts = await prisma.whatsAppAccount.findMany({
    where: { wabaId: { in: [...new Set(wabaIds)] } },
    include: {
      phoneNumbers: true,
      organization: { select: { accountType: true, credentialSettings: true } },
    },
  });
  return accounts.filter(({ organization, ...account }) =>
    secretsFor(account, organization).some((secret) => verifySignature(rawBody, signature, secret)),
  );
}

/** Whether a form request was signed by the Meta app this account is connected through. */
export function mayAskForForms({ account, rawBody, signature }) {
  const secrets = secretsFor(account, account.organization);
  if (!secrets.length) return !env.isProduction;
  return secrets.some((secret) => verifySignature(rawBody, signature, secret));
}

/**
 * Decide which phone numbers named in a delivery its signature may speak for.
 *
 * Each number is checked against its own organization's app secret only. Pooling
 * them would let one tenant sign a payload that also names another's number.
 *
 * @returns {Promise<{ ok: boolean, reason?: string, untrusted: Set<string> }>}
 */
export async function authorizeWhatsAppDelivery({ rawBody, signature, phoneNumberIds = [] }) {
  const matches = (secret) => Boolean(secret) && verifySignature(rawBody, signature, secret);
  const ids = [...new Set(phoneNumberIds.filter(Boolean))];
  const numbers = ids.length
    ? await prisma.whatsAppPhoneNumber.findMany({
        where: { phoneNumberId: { in: ids } },
        select: {
          phoneNumberId: true,
          whatsappAccount: { select: { appSecret: true, connectionMethod: true } },
          organization: { select: { accountType: true, credentialSettings: true } },
        },
      })
    : [];

  if (numbers.length === 0) {
    // Nobody's number: it will be ignored, but still only accept it if signed.
    const stored = await prisma.organizationSettings.findMany({
      where: { metaAppSecret: { not: null } },
      select: { metaAppSecret: true },
    });
    const secrets = [env.meta.appSecret, ...stored.map((row) => safeDecrypt(row.metaAppSecret, "metaAppSecret"))].filter(Boolean);
    if (secrets.length === 0 && !env.isProduction) return { ok: true, untrusted: new Set() };
    return secrets.some(matches)
      ? { ok: true, untrusted: new Set() }
      : { ok: false, reason: "invalid signature", untrusted: new Set(ids) };
  }

  const untrusted = new Set();
  let anySecret = false;
  for (const { phoneNumberId, whatsappAccount, organization } of numbers) {
    const secrets = secretsFor(whatsappAccount, organization);
    if (secrets.length) anySecret = true;
    // A development machine without any secret still accepts unsigned events.
    const open = secrets.length === 0 && !env.isProduction;
    if (!open && !secrets.some(matches)) untrusted.add(phoneNumberId);
  }

  if (untrusted.size < numbers.length) return { ok: true, untrusted };
  return {
    ok: false,
    reason: anySecret ? "invalid signature" : "signature cannot be verified",
    untrusted,
  };
}

/** App secrets allowed to sign Instagram deliveries for one organization. */
export async function instagramWebhookSecrets({ organizationId }) {
  const { row, managed } = await getRow(organizationId);
  const own = row?.instagramAppSecret ? safeDecrypt(row.instagramAppSecret, "instagramAppSecret") : null;
  // Meta does not document which of an app's secrets signs these, so take each.
  const platform = managed ? [env.instagram.appSecret, env.instagram.altSecret, env.meta.appSecret] : [];
  return [own, ...platform].filter(Boolean);
}

/** Every verify token the Instagram handshake should accept. */
export async function listInstagramVerifyTokens() {
  const rows = await prisma.organizationSettings.findMany({
    where: { instagramVerifyToken: { not: null } },
    select: { instagramVerifyToken: true },
  });
  return [
    env.instagram.verifyToken,
    ...rows.map((row) => safeDecrypt(row.instagramVerifyToken, "instagramVerifyToken")),
  ].filter(Boolean);
}

export function metaSecretFields() {
  return [...META_SECRET_FIELDS];
}
