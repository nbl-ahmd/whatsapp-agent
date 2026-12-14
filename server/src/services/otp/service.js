import { randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { prisma } from "../../db/prisma.js";
import { AppError, ValidationError } from "../../lib/errors.js";
import { keyedHash } from "../../lib/tokens.js";
import { normalizeWaId } from "../contacts/service.js";
import { sendMessage } from "../messages/outbound.js";

/**
 * One-time codes over WhatsApp.
 *
 * With an approved authentication template a code can be sent at any time.
 * Without one it goes as ordinary text, which WhatsApp only allows within 24
 * hours of the recipient's last message.
 */

export const OTP_TTL_MS = 5 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
const RESEND_AFTER_MS = 60_000;
const MAX_PER_HOUR = 5;
const WINDOW_MS = 24 * 60 * 60_000;

const hashCode = (id, code) => keyedHash(`otp:${id}:${code}`);
const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

function recipientId(to) {
  const waId = normalizeWaId(to);
  if (!/^\d{7,15}$/.test(waId)) throw new ValidationError("to must be a phone number with its country code");
  return waId;
}

// The shape Meta expects when sending an authentication template.
const templateComponents = (code) => [
  { type: "body", parameters: [{ type: "text", text: code }] },
  { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
];

/** Record a new code, replacing any earlier one, if the limits allow it. */
function issue({ organizationId, waId, code }) {
  const id = randomUUID();
  return prisma.$transaction(async (tx) => {
    // Serialise requests for one recipient so parallel calls cannot beat the limits.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${organizationId}:${waId}`}))`;
    const recent = await tx.otpCode.findMany({
      where: { organizationId, waId, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
      orderBy: { createdAt: "desc" },
    });
    if (recent.length >= MAX_PER_HOUR || Date.now() - recent[0]?.createdAt < RESEND_AFTER_MS) {
      throw new AppError("A code was sent recently. Try again later.", {
        statusCode: 429,
        code: "otp_rate_limited",
      });
    }
    await tx.otpCode.updateMany({
      where: { organizationId, waId, usedAt: null },
      data: { usedAt: new Date() },
    });
    return tx.otpCode.create({
      data: {
        id,
        organizationId,
        waId,
        codeHash: hashCode(id, code),
        expiresAt: new Date(Date.now() + OTP_TTL_MS),
      },
    });
  });
}

export async function requestOtp(
  { organizationId, phoneNumberId, to, templateName = null, language = "en_US" },
  { generate = sixDigits } = {},
) {
  const waId = recipientId(to);

  if (!templateName) {
    const inbound = await prisma.message.count({
      where: {
        organizationId,
        direction: "inbound",
        contact: { waId },
        timestamp: { gt: new Date(Date.now() - WINDOW_MS) },
      },
    });
    if (!inbound) {
      throw new ValidationError(
        "This person has not written in the last 24 hours; an authentication template is required",
      );
    }
  }

  const code = generate();
  const record = await issue({ organizationId, waId, code });

  await sendMessage({
    organizationId,
    phoneNumberId,
    to: waId,
    idempotencyKey: `otp:${record.id}`,
    maskAs: "Verification code (hidden)",
    ...(templateName
      ? {
          type: "template",
          template: { name: templateName, language, components: templateComponents(code) },
        }
      : {
          type: "text",
          text: `Your verification code is ${code}. It expires in 5 minutes. Do not share it.`,
        }),
  });

  return { expiresAt: record.expiresAt };
}

/** True once, for the right code, within its lifetime and attempt limit. */
export async function verifyOtp({ organizationId, to, code }) {
  const waId = recipientId(to);
  const record = await prisma.otpCode.findFirst({
    where: { organizationId, waId, usedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!record) return false;

  // Count the attempt before comparing, so parallel guesses cannot exceed the limit.
  const counted = await prisma.otpCode.updateMany({
    where: { id: record.id, usedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (!counted.count) return false;

  const given = Buffer.from(hashCode(record.id, String(code ?? "")));
  const wanted = Buffer.from(record.codeHash);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return false;

  const used = await prisma.otpCode.updateMany({
    where: { id: record.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  return used.count === 1;
}
