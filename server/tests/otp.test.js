import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { requestOtp, verifyOtp, OTP_MAX_ATTEMPTS } from "../src/services/otp/service.js";

const slug = `otp-${Math.random().toString(36).slice(2, 8)}`;

after(async () => {
  await prisma.organization.deleteMany({ where: { slug } });
  await prisma.$disconnect();
});

test("codes are never stored, work once, lock out and are rate limited", async () => {
  const { id: organizationId } = await prisma.organization.create({ data: { name: "OTP", slug } });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "sim", status: "ACTIVE" },
  });
  const { phoneNumberId } = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `${slug}-pn`,
      displayPhoneNumber: "+15550155",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  const to = "+91 90000 00001";
  const send = (code, extra = { templateName: "login" }) =>
    requestOtp({ organizationId, phoneNumberId, to, ...extra }, { generate: () => code });
  // Skip the resend cooldown by ageing earlier codes.
  const age = () =>
    prisma.otpCode.updateMany({
      where: { organizationId },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });
  const check = (code) => verifyOtp({ organizationId, to, code });

  await assert.rejects(send("111111", {}), /last 24 hours/);

  await send("482913");
  await assert.rejects(send("000000"), /sent recently/);
  const stored = JSON.stringify([
    await prisma.otpCode.findMany({ where: { organizationId } }),
    await prisma.message.findMany({ where: { organizationId } }),
    await prisma.conversation.findMany({ where: { organizationId } }),
    await prisma.job.findMany({ where: { organizationId } }),
  ]);
  assert.ok(!stored.includes("482913"));
  assert.equal(await check("482913"), true);
  assert.equal(await check("482913"), false);

  await age();
  await send("222222");
  await age();
  await send("333333");
  assert.equal(await check("222222"), false);
  const guesses = await Promise.all(Array.from({ length: 12 }, () => check("999999")));
  assert.ok(!guesses.includes(true));
  const latest = await prisma.otpCode.findFirst({ where: { organizationId, usedAt: null } });
  assert.equal(latest.attempts, OTP_MAX_ATTEMPTS);
  assert.equal(await check("333333"), false);

  await age();
  await send("444444");
  await prisma.otpCode.updateMany({ where: { organizationId }, data: { expiresAt: new Date(0) } });
  assert.equal(await check("444444"), false);

  await age();
  await send("555555");
  await age();
  await assert.rejects(send("666666"), /sent recently/);
});
