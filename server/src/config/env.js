/**
 * Central environment configuration for the standalone backend.
 *
 * Rules:
 * - Never log the values returned here (they may contain secrets).
 * - Missing optional values are allowed; missing required values fail when the
 *   dependent feature is actually used, not at import time.
 *
 * Local `.env` files are loaded best-effort. In production (e.g. Render) the
 * platform injects variables directly.
 */

function loadEnvFiles() {
  for (const file of [".env", "../.env", "server/.env"]) {
    try {
      process.loadEnvFile(file);
    } catch {
      // file may not exist; ignore
    }
  }
}

if (process.env.DATABASE_URL === undefined && process.env.PORT === undefined) {
  loadEnvFiles();
}

function optional(name, fallback = "") {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

export const env = {
  nodeEnv: optional("NODE_ENV", "development"),
  isProduction: process.env.NODE_ENV === "production",

  // Server binding. Render provides PORT; never hardcode it in production.
  port: Number(optional("PORT", "4000")),
  host: optional("HOST", "0.0.0.0"),

  // Browser origin(s) allowed to call this API (comma separated).
  frontendUrl: optional("FRONTEND_URL", "http://localhost:3000"),

  // Account emails (password reset, verification). Needs both the key and a
  // sender on a domain verified with Resend; without them the features are off.
  email: {
    resendApiKey: optional("RESEND_API_KEY"),
    from: optional("EMAIL_FROM"),
  },

  logLevel: optional("LOG_LEVEL", "info"),

  // Optional POST target for unhandled server errors (Phase 10 monitoring).
  errorWebhookUrl: optional("ERROR_WEBHOOK_URL"),

  // Session tokens. Falls back to ENCRYPTION_KEY so a local .env only needs one
  // generated secret; both must be set explicitly in production.
  authSecret: optional("AUTH_SECRET", optional("ENCRYPTION_KEY")),
  authTokenTtlHours: Number(optional("AUTH_TOKEN_TTL_HOURS", "168")),

  databaseUrl: optional("DATABASE_URL"),
  redisUrl: optional("REDIS_URL"),
  encryptionKey: optional("ENCRYPTION_KEY"),

  // Platform settings: every customer authorizes this one Instagram app.
  instagram: {
    // The Meta app (not the separate "Instagram app") and its login configuration.
    configId: optional("INSTAGRAM_CONFIG_ID"),
    appId: optional("INSTAGRAM_APP_ID"),
    appSecret: optional("INSTAGRAM_APP_SECRET"),
    verifyToken: optional("INSTAGRAM_VERIFY_TOKEN"),
    // The Meta app secret, in case Meta signs Instagram deliveries with it.
    altSecret: optional("INSTAGRAM_WEBHOOK_ALT_SECRET"),
    graphVersion: optional("INSTAGRAM_GRAPH_API_VERSION", "v27.0"),
  },

  meta: {
    graphApiBaseUrl: optional("WHATSAPP_GRAPH_API_BASE_URL", "https://graph.facebook.com"),
    graphApiVersion: optional("WHATSAPP_GRAPH_API_VERSION", "v21.0"),
    verifyToken: optional("WHATSAPP_VERIFY_TOKEN"),
    appSecret: optional("WHATSAPP_APP_SECRET"),
    accessToken: optional("WHATSAPP_ACCESS_TOKEN"),
    phoneNumberId: optional("WHATSAPP_PHONE_NUMBER_ID"),
    businessAccountId: optional("WHATSAPP_BUSINESS_ACCOUNT_ID"),
    // Embedded Signup: our app and its login configuration. Off unless both are
    // set, along with the app secret above, which must be the same app's.
    appId: optional("WHATSAPP_APP_ID"),
    embeddedSignupConfigId: optional("WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID"),
    // Until Meta approves our app only people with a role in it can sign up, so
    // only the people who run the service see the button. "true" opens it to all.
    embeddedSignupOpen: optional("WHATSAPP_EMBEDDED_SIGNUP_OPEN") === "true",
    // Numbers that stay in the WhatsApp Business app too. Needs three more webhook
    // fields at Meta: smb_message_echoes, smb_app_state_sync and history.
    coexistence: optional("WHATSAPP_COEXISTENCE") === "true",
    blockedNumbers: optional("WHATSAPP_BLOCKED_NUMBERS", ""),
  },

  ai: {
    // "openai" (OpenAI-compatible /chat/completions) or "mock" (deterministic
    // local provider used when no API key is configured).
    provider: optional("AI_PROVIDER") || (optional("AI_API_KEY") ? "openai" : "mock"),
    apiKey: optional("AI_API_KEY"),
    baseUrl: optional("AI_BASE_URL", "https://api.openai.com/v1"),
    model: optional("AI_MODEL", "gpt-6-luna"),
  },

  // Voice calls. Off unless both are set; see docs/CALLING.md.
  calls: {
    // Both empty: the service that carries the sound runs beside this one (services/calls/local.js).
    mediaUrl: optional("CALLS_MEDIA_URL"),
    mediaSecret: optional("CALLS_MEDIA_SECRET"),
    model: optional("CALLS_MODEL"),
  },

  // Per-process fixed-window limits. Override the defaults only when real
  // traffic shows they are wrong for the deployment.
  rateLimit: {
    authMax: Number(optional("AUTH_RATE_LIMIT_MAX", "20")),
    authWindowMs: Number(optional("AUTH_RATE_LIMIT_WINDOW_MS", "900000")),
    webhookMax: Number(optional("WEBHOOK_RATE_LIMIT_MAX", "600")),
    webhookWindowMs: Number(optional("WEBHOOK_RATE_LIMIT_WINDOW_MS", "60000")),
    messageMax: Number(optional("MESSAGE_RATE_LIMIT_MAX", "60")),
    messageWindowMs: Number(optional("MESSAGE_RATE_LIMIT_WINDOW_MS", "60000")),
  },
};

/**
 * Assert that environment variables are present.
 * @param {string[]} names
 * @returns {Record<string, string>}
 */
export function requireEnv(names) {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}. ` +
        "Copy .env.example to .env and fill them in.",
    );
  }
  return Object.fromEntries(names.map((name) => [name, process.env[name]]));
}

/**
 * Validate the configuration for a given feature group. Used at runtime by the
 * module that needs it, so the rest of the app can boot without credentials.
 * @param {"meta" | "ai" | "database" | "redis"} group
 */
export function requireFeature(group) {
  switch (group) {
    case "database":
      return requireEnv(["DATABASE_URL"]);
    case "redis":
      return requireEnv(["REDIS_URL"]);
    case "meta":
      return requireEnv([
        "WHATSAPP_VERIFY_TOKEN",
        "WHATSAPP_APP_SECRET",
        "WHATSAPP_ACCESS_TOKEN",
        "WHATSAPP_PHONE_NUMBER_ID",
      ]);
    case "ai":
      return requireEnv(["AI_API_KEY"]);
    default:
      throw new Error(`Unknown feature group: ${group}`);
  }
}
