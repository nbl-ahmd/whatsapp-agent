import assert from "node:assert/strict";
import { after, test } from "node:test";

const { prisma } = await import("../src/db/prisma.js");
const { PLANS, assertWithinPlan, getPlanUsage } = await import("../src/services/plans/index.js");
const { createAccount, updatePhoneNumber } = await import("../src/services/whatsapp/accounts.js");
const { sendToConversation } = await import("../src/services/messages/outbound.js");

const slug = `plans-test-${Date.now()}`;
after(async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: slug } } });
  await prisma.$disconnect();
});

const organization = (plan, suffix = plan) =>
  prisma.organization.create({ data: { name: suffix, slug: `${slug}-${suffix}`, plan } });

test("a plan stops new things at its limit, and unlimited never does", async () => {
  const small = await organization("trial");
  const big = await organization("unlimited");
  const rules = (org) =>
    prisma.automation.createMany({
      data: Array.from({ length: PLANS.trial.automations }, (_, index) => ({
        organizationId: org.id,
        name: `rule ${index}`,
        trigger: "MESSAGE_RECEIVED",
        conditions: [],
        actions: [],
      })),
    });
  await assertWithinPlan(small.id, "automations");
  await rules(small);
  await rules(big);
  await assert.rejects(assertWithinPlan(small.id, "automations"), /limit for automations is 5/);
  await assertWithinPlan(big.id, "automations");
  const usage = await getPlanUsage(small.id);
  assert.equal(usage.items.find((item) => item.key === "automations").used, 5);
});

test("the monthly allowance holds back automatic sends, not a person's reply", async (t) => {
  const org = await organization("trial", "messages");
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId: org.id, name: "a" },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId: org.id,
      whatsappAccountId: account.id,
      phoneNumberId: slug,
      displayPhoneNumber: "+15550000000",
      providerMode: "simulator",
    },
  });
  const contact = await prisma.contact.create({
    data: { organizationId: org.id, waId: "15551230000" },
  });
  const conversation = await prisma.conversation.create({
    data: { organizationId: org.id, contactId: contact.id, phoneNumberId: number.id },
  });
  const limit = PLANS.trial.monthlyMessages;
  await prisma.message.createMany({
    data: Array.from({ length: limit }, () => ({
      organizationId: org.id,
      conversationId: conversation.id,
      contactId: contact.id,
      phoneNumberId: number.id,
      direction: "outbound",
      type: "text",
      status: "sent",
    })),
  });
  const send = (extra) =>
    sendToConversation({ organizationId: org.id, conversation, contact, text: "hi", ...extra });

  await assert.rejects(send(), /limit for messages this month is 500/);
  assert.equal((await send({ typedByPerson: true })).message.status, "sent");
  assert.equal((await send({ essential: true })).message.status, "sent");
});

test("a practice number leaves room for the real one, and cannot be used to get around the limit", async () => {
  const org = await organization("trial", "practice");
  const add = (name, providerMode) =>
    createAccount({
      organizationId: org.id,
      name,
      phoneNumberId: `${slug}-${name}`,
      displayPhoneNumber: "+15550000001",
      providerMode,
    });
  await add("practice", "simulator");
  await assert.rejects(add("practice-2", "simulator"), /already have a practice number/);
  await add("real", "meta");
  await assert.rejects(add("real-2", "meta"), /limit for WhatsApp numbers is 1/);

  const practice = await prisma.whatsAppPhoneNumber.findUnique({
    where: { phoneNumberId: `${slug}-practice` },
  });
  await assert.rejects(
    updatePhoneNumber({ organizationId: org.id, id: practice.id, data: { providerMode: "meta" } }),
    /limit for WhatsApp numbers is 1/,
  );
});
