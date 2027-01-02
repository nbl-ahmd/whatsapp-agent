import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { env } from "../src/config/env.js";
import { createHmac } from "node:crypto";
import {
  authorizeWhatsAppDelivery,
  getAiConfig,
  getCredentialSettings,
  getInstagramConfig,
  getMetaConfig,
  instagramWebhookSecrets,
  listWebhookVerifyTokens,
  updateCredentialSettings,
} from "../src/services/settings/index.js";
import { chatCompletion } from "../src/services/ai/provider.js";
import { bootstrapOrganizationDefaults } from "../src/services/organizations/service.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";

const suffix = Math.random().toString(36).slice(2, 8);
const createdOrganizations = [];

after(async () => {
  for (const organizationId of createdOrganizations) {
    await prisma.organization.delete({ where: { id: organizationId } }).catch(() => null);
  }
  await prisma.$disconnect();
});

async function createTenant(label, accountType = "byok") {
  const organization = await prisma.organization.create({
    data: { name: `Settings ${label}`, slug: `settings-test-${label}-${suffix}`, accountType },
  });
  createdOrganizations.push(organization.id);
  return organization;
}

const sign = (body, secret) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

test("BYOK secrets are encrypted at rest and never serialized to clients", async () => {
  const organization = await createTenant("encrypt");
  const appSecret = "meta-app-secret-value";
  const aiKey = "sk-test-secret-value";

  await updateCredentialSettings({
    organizationId: organization.id,
    data: {
      meta: {
        appSecret,
        verifyToken: "verify-me",
        accessToken: "EAAG-test-token",
        graphApiVersion: "v22.0",
      },
      ai: { provider: "openai", apiKey: aiKey, model: "gpt-test" },
    },
  });

  const row = await prisma.organizationSettings.findUnique({
    where: { organizationId: organization.id },
  });

  assert.ok(row.metaAppSecret.startsWith("enc.v1:"));
  assert.ok(!row.metaAppSecret.includes(appSecret));
  assert.ok(row.aiApiKey.startsWith("enc.v1:"));
  assert.ok(!row.aiApiKey.includes(aiKey));

  const serialized = await getCredentialSettings({ organizationId: organization.id });
  const json = JSON.stringify(serialized);
  assert.ok(!json.includes(appSecret));
  assert.ok(!json.includes(aiKey));
  assert.ok(!json.includes("enc.v1:"));
  assert.equal(serialized.meta.appSecretConfigured, true);
  assert.equal(serialized.meta.source.appSecret, "settings");
  assert.equal(serialized.ai.provider, "openai");
  assert.equal(serialized.ai.model, "gpt-test");

  const meta = await getMetaConfig({ organizationId: organization.id });
  assert.equal(meta.appSecret, appSecret);
  assert.equal(meta.verifyToken, "verify-me");
  assert.equal(meta.accessToken, "EAAG-test-token");
  assert.equal(meta.graphApiVersion, "v22.0");

  const ai = await getAiConfig({ organizationId: organization.id });
  assert.equal(ai.apiKey, aiKey);
  assert.equal(ai.provider, "openai");
});

test("clearing a stored secret removes it", async () => {
  const organization = await createTenant("clear");

  await updateCredentialSettings({
    organizationId: organization.id,
    data: { meta: { appSecret: "temporary-secret" } },
  });

  await updateCredentialSettings({
    organizationId: organization.id,
    data: { meta: { appSecret: "" } },
  });

  const row = await prisma.organizationSettings.findUnique({
    where: { organizationId: organization.id },
  });
  assert.equal(row.metaAppSecret, null);

  const serialized = await getCredentialSettings({ organizationId: organization.id });
  assert.equal(serialized.meta.stored.appSecret, false);
  assert.notEqual(serialized.meta.source.appSecret, "settings");
});

test("webhook verification accepts tokens and app secrets stored per organization", async () => {
  const organization = await createTenant("webhook");

  await updateCredentialSettings({
    organizationId: organization.id,
    data: {
      meta: { appSecret: "signing-secret", verifyToken: "handshake-token" },
    },
  });

  const tokens = await listWebhookVerifyTokens();
  assert.ok(tokens.includes("handshake-token"));

  const rawBody = "{}";
  const deliver = (secret) =>
    authorizeWhatsAppDelivery({ rawBody, signature: sign(rawBody, secret), phoneNumberIds: [] });
  assert.equal((await deliver("signing-secret")).ok, true);
  assert.equal((await deliver("someone-else")).ok, false);
});

test("an unsupported AI provider is rejected", async () => {
  const organization = await createTenant("provider");

  await assert.rejects(
    () =>
      updateCredentialSettings({
        organizationId: organization.id,
        data: { ai: { provider: "not-a-provider" } },
      }),
    /must be one of/,
  );
});

function platformKeys(t) {
  const before = [{ ...env.meta }, { ...env.ai }, env.isProduction];
  Object.assign(env.meta, { accessToken: "platform-token", appSecret: "platform-secret", verifyToken: "platform-verify" });
  Object.assign(env.ai, { apiKey: "platform-ai", provider: "openai", baseUrl: "https://ai.platform.test" });
  t.after(() => {
    Object.assign(env.meta, before[0]);
    Object.assign(env.ai, before[1]);
    env.isProduction = before[2];
  });
}

test("only a managed organization may use the platform's keys", async (t) => {
  platformKeys(t);
  const own = await createTenant("own-keys");
  const managed = await createTenant("managed", "managed");

  const ownMeta = await getMetaConfig({ organizationId: own.id });
  const ownAi = await getAiConfig({ organizationId: own.id });
  assert.deepEqual(
    [ownMeta.accessToken, ownMeta.appSecret, ownMeta.verifyToken, ownAi.apiKey, ownAi.ready],
    [null, null, null, null, false],
  );
  assert.equal((await getMetaConfig({ organizationId: managed.id })).accessToken, "platform-token");
  assert.equal((await getAiConfig({ organizationId: managed.id })).apiKey, "platform-ai");
});

test("AI included means the platform's AI, never its Meta or Instagram keys", async (t) => {
  platformKeys(t);
  const instagram = { ...env.instagram };
  Object.assign(env.instagram, { appId: "1", appSecret: "platform-ig", configId: "2" });
  t.after(() => Object.assign(env.instagram, instagram));
  const { id: organizationId } = await createTenant("ai-included", "ai_included");

  const meta = await getMetaConfig({ organizationId });
  assert.deepEqual([meta.accessToken, meta.appSecret, meta.verifyToken], [null, null, null]);
  assert.equal((await getInstagramConfig({ organizationId })).configured, false);
  assert.deepEqual(await instagramWebhookSecrets({ organizationId }), []);
  assert.equal((await getCredentialSettings({ organizationId })).accountType, "ai_included");

  // Nor may a delivery signed by the platform's app speak for its number.
  const account = await prisma.whatsAppAccount.create({ data: { organizationId, name: "own" } });
  const phoneNumberId = `ai-included-${suffix}`;
  await prisma.whatsAppPhoneNumber.create({
    data: { organizationId, whatsappAccountId: account.id, phoneNumberId, displayPhoneNumber: "+15550102", status: "CONNECTED" },
  });
  env.isProduction = true;
  const rawBody = Buffer.from("{}");
  const delivery = await authorizeWhatsAppDelivery({
    rawBody,
    signature: sign(rawBody, "platform-secret"),
    phoneNumberIds: [phoneNumberId],
  });
  assert.equal(delivery.ok, false);
});

test("the platform's key only runs the platform's model, whatever was chosen before", async (t) => {
  platformKeys(t);
  env.ai.model = "platform-model";
  const { id: organizationId } = await createTenant("stale-model", "ai_included");
  await updateCredentialSettings({ organizationId, data: { ai: { provider: "mock", model: "gpt-expensive" } } });

  const config = await getAiConfig({ organizationId });
  assert.deepEqual([config.provider, config.model, config.ready], ["openai", "platform-model", true]);
  let asked;
  const fetchImpl = async (_url, { body }) => {
    asked = JSON.parse(body).model;
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
  };
  await chatCompletion({ messages: [], model: "gpt-expensive", config, fetchImpl });
  assert.equal(asked, "platform-model");

  // Its own key brings its own choice back.
  await updateCredentialSettings({ organizationId, data: { ai: { provider: "openai", apiKey: "own" } } });
  const own = await getAiConfig({ organizationId });
  assert.deepEqual([own.apiKey, own.model, own.modelFixed], ["own", "gpt-expensive", false]);
  assert.equal(own.baseUrl, "https://api.openai.com/v1");
});

test("the platform's keys are never sent to an address a tenant chose", async (t) => {
  platformKeys(t);
  const managed = await createTenant("redirect", "managed");
  await updateCredentialSettings({
    organizationId: managed.id,
    data: {
      ai: { baseUrl: "https://evil.example/v1" },
      meta: { graphApiBaseUrl: "https://evil.example" },
    },
  });
  const ai = await getAiConfig({ organizationId: managed.id });
  assert.deepEqual([ai.apiKey, ai.baseUrl], ["platform-ai", "https://ai.platform.test"]);
  const meta = await getMetaConfig({ organizationId: managed.id });
  assert.equal(meta.accessToken, "platform-token");
  assert.notEqual(meta.graphApiBaseUrl, "https://evil.example");
});

test("production refuses private addresses", async (t) => {
  platformKeys(t);
  const own = await createTenant("private-url");
  env.isProduction = true;
  for (const baseUrl of [
    "http://1.1.1.1/v1",
    "https://127.0.0.1/v1",
    "https://10.1.2.3/v1",
    "https://169.254.169.254/latest",
    "https://[::1]/v1",
    "https://[::ffff:127.0.0.1]/v1",
    "https://localhost/v1",
  ]) {
    await assert.rejects(
      () => updateCredentialSettings({ organizationId: own.id, data: { ai: { baseUrl } } }),
      /https:|public internet/,
      baseUrl,
    );
  }
  await updateCredentialSettings({ organizationId: own.id, data: { ai: { baseUrl: "https://1.1.1.1/v1" } } });
});

test("a signature speaks only for the numbers of whoever holds the secret", async () => {
  const numbers = {};
  for (const label of ["attacker", "victim"]) {
    const organization = await createTenant(label);
    await updateCredentialSettings({
      organizationId: organization.id,
      data: { meta: { appSecret: `${label}-secret` } },
    });
    const account = await prisma.whatsAppAccount.create({
      data: { organizationId: organization.id, name: label },
    });
    numbers[label] = `${label}-${suffix}`;
    await prisma.whatsAppPhoneNumber.create({
      data: {
        organizationId: organization.id,
        whatsappAccountId: account.id,
        phoneNumberId: numbers[label],
        displayPhoneNumber: "+15550100",
      },
    });
  }
  const rawBody = JSON.stringify({ numbers });
  const deliver = (phoneNumberIds) =>
    authorizeWhatsAppDelivery({ rawBody, signature: sign(rawBody, "attacker-secret"), phoneNumberIds });

  const mixed = await deliver([numbers.attacker, numbers.victim]);
  assert.equal(mixed.ok, true);
  assert.deepEqual([...mixed.untrusted], [numbers.victim]);
  assert.equal((await deliver([numbers.victim])).ok, false);
});

test("a Google key with no model chosen uses the one that works with free keys", async () => {
  const organization = await createTenant("free-gemini");
  const save = (ai) => updateCredentialSettings({ organizationId: organization.id, data: { ai } });
  const model = async () => (await getAiConfig({ organizationId: organization.id })).model;
  await save({ provider: "openai", apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" });
  assert.equal(await model(), "gemini-3.5-flash-lite");
  // A paid key can use a bigger one.
  await save({ model: "gemini-helium" });
  assert.equal(await model(), "gemini-helium");
});

test("a model the AI service cannot run gives way to the default", async () => {
  const { id: organizationId } = await createTenant("wrong-model");
  const google = "https://generativelanguage.googleapis.com/v1beta/openai";
  const openai = "https://api.openai.com/v1";
  const save = async (ai) => {
    await updateCredentialSettings({ organizationId, data: { ai: { provider: "openai", apiKey: "key", ...ai } } });
    return getAiConfig({ organizationId });
  };
  let asked;
  const fetchImpl = async (_url, { body }) => {
    asked = JSON.parse(body).model;
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
  };
  const ask = async (model, config) => {
    await chatCompletion({ messages: [], model, config, fetchImpl });
    return asked;
  };

  // The agent still names an OpenAI model, and the business brought a Google key.
  let config = await save({ baseUrl: google, model: "gemini-3.8-flash" });
  assert.equal(await ask("gpt-4o-mini", config), "gemini-3.8-flash");
  assert.equal(await ask("gemini-helium", config), "gemini-helium");
  assert.equal(await ask("", config), "gemini-3.8-flash");

  // Back to OpenAI, with Google's model left in Settings.
  config = await save({ baseUrl: openai });
  assert.equal(config.model, "gpt-6-luna");
  assert.equal(await ask("gemini-helium", config), "gpt-6-luna");
  assert.equal(await ask("gpt-6.1-terra", config), "gpt-6.1-terra");
  // Switched off by OpenAI on 14 January 2027.
  assert.equal(await ask("gpt-4o-mini", config), "gpt-6-luna");
  assert.equal((await save({ model: "gpt-4o-mini" })).model, "gpt-6-luna");
});

test("a new business starts on the default model", async () => {
  const { id: organizationId } = await createTenant("new-agent");
  await bootstrapOrganizationDefaults({ organizationId });
  await prisma.aIAgent.create({ data: { organizationId, name: "Plain" } });
  const agents = await prisma.aIAgent.findMany({ where: { organizationId } });
  assert.deepEqual(agents.map(({ model }) => model), ["", ""]);
});
