import { env } from "../config/env.js";
import { createRateLimiter } from "../lib/rateLimit.js";

/**
 * Shared limiter instances. They are process-local; counters reset on deploy.
 * Limits are configured in server/src/config/env.js.
 */

// Login, register, reset and verify: keyed by client IP to slow credential stuffing.
export const authLimiter = createRateLimiter({
  windowMs: env.rateLimit.authWindowMs,
  max: env.rateLimit.authMax,
  name: "auth",
  message: "Too many attempts. Try again later.",
});

// Meta retries webhooks, so keep this generous; it only stops floods.
export const webhookLimiter = createRateLimiter({
  windowMs: env.rateLimit.webhookWindowMs,
  max: env.rateLimit.webhookMax,
  name: "webhook",
  message: "Webhook rate limit exceeded",
});

// Outbound sends: per organization when authenticated, otherwise per IP.
export const messageLimiter = createRateLimiter({
  windowMs: env.rateLimit.messageWindowMs,
  max: env.rateLimit.messageMax,
  name: "message",
  keyGenerator: (req) => req.auth?.organizationId ?? req.ip,
  message: "Too many outbound messages. Try again shortly.",
});

// Replies typed in the inbox: per person, so one busy teammate cannot block another.
export const replyLimiter = createRateLimiter({
  windowMs: env.rateLimit.messageWindowMs,
  max: env.rateLimit.messageMax,
  name: "reply",
  keyGenerator: (req) => req.auth?.userId ?? req.ip,
  message: "You are sending very quickly. Wait a moment and try again.",
});

// Files picked in the inbox: each one takes disk space and time while it passes through.
export const uploadLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 20,
  name: "upload",
  keyGenerator: (req) => req.auth?.userId ?? req.ip,
  message: "You are sending files very quickly. Wait a minute and try again.",
});

// Each AI test costs money on the business's key.
export const aiTestLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 20,
  name: "ai-test",
  keyGenerator: (req) => req.auth?.organizationId ?? req.ip,
  message: "Too many AI tests. Wait a minute and try again.",
});

// Each reported payment emails the people who run the service.
export const paymentReportLimiter = createRateLimiter({
  windowMs: 60 * 60_000,
  max: 20,
  name: "payment-report",
  keyGenerator: (req) => req.auth?.organizationId ?? req.ip,
  message: "Too many payments reported. Try again in an hour, or contact us.",
});
