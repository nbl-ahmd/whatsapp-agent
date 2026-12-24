import { createHash, randomBytes } from "node:crypto";
import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { ConflictError, RateLimitError, ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { hashPassword } from "../../lib/password.js";
import { emailEnabled, sendEmail } from "../email/index.js";

/**
 * Links sent by email: password reset and address verification. Each token is
 * random, stored only as a hash, expires, and works once.
 */

const HOUR = 3_600_000;
const MAX_PER_HOUR = 3;
const KINDS = {
  reset: {
    ttlMs: HOUR,
    path: "/reset-password",
    subject: "Reset your password",
    text: (link) =>
      `Someone asked to reset the password of your WhatsApp Agent account.\n\nChoose a new password here (works once, for one hour):\n${link}\n\nIf this was not you, ignore this email. Your password stays the same.`,
  },
  verify: {
    ttlMs: 48 * HOUR,
    path: "/verify-email",
    subject: "Confirm your email address",
    text: (link) =>
      `Confirm that this is your email address, so you can reset your password if you ever need to.\n\nThe link works once, for two days:\n${link}\n\nIf you did not create a WhatsApp Agent account, ignore this email.`,
  },
};

const hash = (token) => createHash("sha256").update(token).digest("hex");

/** Never taken from the request: a forged Host header must not aim the link. */
function appUrl() {
  const origin = env.frontendUrl
    .split(",")
    .map((value) => value.trim())
    .find((value) => value && !value.includes("*"));
  if (!origin) throw new Error("FRONTEND_URL needs a full address for email links");
  return origin.replace(/\/+$/, "");
}

/** @returns {Promise<boolean>} false when this person was sent too many already */
async function sendLink(user, purpose) {
  const kind = KINDS[purpose];
  const recent = await prisma.emailToken.count({
    where: { userId: user.id, purpose, createdAt: { gt: new Date(Date.now() - HOUR) } },
  });
  if (recent >= MAX_PER_HOUR) return false;

  const token = randomBytes(32).toString("base64url");
  // Old rows are of no use to anyone.
  await prisma.emailToken.deleteMany({
    where: { userId: user.id, expiresAt: { lt: new Date(Date.now() - HOUR) } },
  });
  await prisma.emailToken.create({
    data: {
      userId: user.id,
      purpose,
      tokenHash: hash(token),
      expiresAt: new Date(Date.now() + kind.ttlMs),
    },
  });
  // After "#", so the token never reaches a server log or a Referer header.
  const link = `${appUrl()}${kind.path}#token=${token}`;
  await sendEmail({ to: user.email, subject: kind.subject, text: kind.text(link) });
  return true;
}

/** Marks the token used and returns its user id. Two requests cannot both win. */
async function claim(tx, token, purpose) {
  const where = {
    tokenHash: hash(typeof token === "string" ? token : ""),
    purpose,
    usedAt: null,
    expiresAt: { gt: new Date() },
    user: { isActive: true },
  };
  const { count } = await tx.emailToken.updateMany({ where, data: { usedAt: new Date() } });
  if (!count) throw new ValidationError("This link has expired or was already used. Ask for a new one.");
  return (await tx.emailToken.findUnique({ where: { tokenHash: where.tokenHash } })).userId;
}

/**
 * Says nothing about whether the address has an account. The controller does
 * not wait for it either, so the response time gives nothing away.
 */
export async function requestPasswordReset({ email }) {
  if (!emailEnabled()) return;
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user?.isActive) return;
  await sendLink(user, "reset");
}

export async function resetPassword({ token, newPassword, req = null }) {
  // First, so that a password that is too short does not use up the link.
  const passwordHash = await hashPassword(newPassword);
  const user = await prisma.$transaction(async (tx) => {
    const userId = await claim(tx, token, "reset");
    await tx.emailToken.updateMany({
      where: { userId, purpose: "reset", usedAt: null },
      data: { usedAt: new Date() },
    });
    const { emailVerifiedAt } = await tx.user.findUnique({ where: { id: userId } });
    return tx.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        sessionVersion: { increment: 1 },
        // Opening the link proved that the address is theirs.
        emailVerifiedAt: emailVerifiedAt ?? new Date(),
      },
    });
  });
  await recordAudit({
    organizationId: user.organizationId,
    userId: user.id,
    action: "auth.password_reset",
    entityType: "User",
    entityId: user.id,
    req,
  });
  return { changed: true };
}

export async function requestVerification({ userId }) {
  if (!emailEnabled()) throw new ConflictError("Email is not set up on this server yet");
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (user.emailVerifiedAt) return { alreadyVerified: true };
  if (!(await sendLink(user, "verify"))) {
    throw new RateLimitError("We already sent a few emails. Check your spam folder, or try again in an hour.");
  }
  return { sent: true };
}

/** After sign-up: a failed email must not fail the sign-up. */
export function sendVerificationInBackground(user) {
  if (!emailEnabled()) return;
  sendLink(user, "verify").catch((error) =>
    logger.warn("Could not send the verification email", { userId: user.id, error: error.message }),
  );
}

export async function verifyEmail({ token }) {
  await prisma.$transaction(async (tx) => {
    const userId = await claim(tx, token, "verify");
    await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
  });
  return { verified: true };
}
