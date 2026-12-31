import { createApiKey, listApiKeys, revokeApiKey } from "../services/auth/apiKeys.js";
import { chatCompletion } from "../services/ai/provider.js";
import { recordAiTest } from "../services/onboarding/index.js";
import {
  getAiConfig,
  getCredentialSettings,
  updateCredentialSettings,
} from "../services/settings/index.js";
import { created, ok } from "../utils/http.js";

/** GET /api/settings - effective BYOK configuration, secrets redacted. */
export async function show(req, res) {
  const settings = await getCredentialSettings({ organizationId: req.auth.organizationId });
  return ok(res, settings);
}

/** PATCH /api/settings - update Meta and/or AI credentials (admin only). */
export async function update(req, res) {
  const settings = await updateCredentialSettings({
    organizationId: req.auth.organizationId,
    data: req.body ?? {},
    req,
  });
  return ok(res, settings);
}

/**
 * POST /api/settings/test-ai - make one tiny completion with the saved config so
 * the operator can prove the key works before a customer message hits it. It
 * offers a tool, because an agent always does and some models refuse them.
 */
export async function testAi(req, res) {
  const { organizationId } = req.auth;
  const config = await getAiConfig({ organizationId });

  const completion = await chatCompletion({
    messages: [
      {
        role: "user",
        content: "Reply with the single word OK.",
      },
    ],
    tools: [
      { name: "ping", description: "Not needed here.", inputSchema: { type: "object", properties: {} } },
    ],
    // Room for a tool call as well: some providers refuse a reply that is cut off.
    maxTokens: 64,
    temperature: 0,
    config,
    // Someone is watching: say it is slow rather than make them wait twice.
    retrySlow: false,
  }).catch(async (error) => {
    await recordAiTest({ organizationId, ok: false });
    throw error;
  });
  await recordAiTest({ organizationId, ok: true });

  return ok(res, {
    ok: true,
    provider: completion.provider,
    model: config.model,
    text: completion.text,
  });
}

export async function apiKeys(req, res) {
  return ok(res, { apiKeys: await listApiKeys({ organizationId: req.auth.organizationId }) });
}

export async function addApiKey(req, res) {
  const apiKey = await createApiKey({
    organizationId: req.auth.organizationId,
    name: req.body?.name,
    userId: req.auth.userId,
    req,
  });
  return created(res, { apiKey });
}

export async function removeApiKey(req, res) {
  await revokeApiKey({
    organizationId: req.auth.organizationId,
    id: req.params.id,
    userId: req.auth.userId,
    req,
  });
  return ok(res, { revoked: true });
}
