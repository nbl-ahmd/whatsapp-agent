import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { consentKeyword } from "../src/services/contacts/consent.js";
import { sendTemplateMessage, sendTextMessage } from "../src/services/messages/outbound.js";
import { handleWhatsAppWebhook } from "../src/services/webhooks/process.js";
import { processInboundEvent } from "../src/services/workers/index.js";

const suffix = Math.random().toString(36).slice(2, 8);

after(async () => {
  await prisma.webhookEvent.deleteMany({ where: { organization: { slug: `consent-${suffix}` } } });
  await prisma.organization.deleteMany({ where: { slug: `consent-${suffix}` } });
  await prisma.$disconnect();
});

test("only a whole-message keyword counts", () => {
  assert.equal(consentKeyword(" Stop. "), "out");
  assert.equal(consentKeyword("START"), "in");
  assert.equal(consentKeyword("please stop by tomorrow"), null);
});

test("STOP blocks templates and is confirmed once; START restores", async () => {
  const organization = await prisma.organization.create({
    data: { name: "Consent", slug: `consent-${suffix}` },
  });
  const organizationId = organization.id;
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "sim", status: "ACTIVE" },
  });
  const phoneNumber = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `consent-pn-${suffix}`,
      displayPhoneNumber: "+15550111",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  const waId = "15550122";

  const receive = async (text, n) => {
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: phoneNumber.phoneNumberId },
                messages: [
                  { from: waId, id: `wamid.consent.${suffix}.${n}`, timestamp: "1700000000", type: "text", text: { body: text } },
                ],
              },
            },
          ],
        },
      ],
    };
    await handleWhatsAppWebhook({ rawBody: JSON.stringify(payload), payload, headers: {} });
    const job = await prisma.job.findFirst({
      where: { organizationId, payload: { path: ["type"], equals: "MESSAGE_RECEIVED" } },
      orderBy: { createdAt: "desc" },
    });
    await processInboundEvent(job.payload);
    await processInboundEvent(job.payload);
  };
  const contact = () => prisma.contact.findFirst({ where: { organizationId, waId } });
  const replies = () => prisma.message.count({ where: { organizationId, direction: "outbound" } });
  const template = () =>
    sendTemplateMessage({ organizationId, phoneNumberId: phoneNumber.phoneNumberId, to: waId, name: "promo" });

  await receive("STOP", 1);
  assert.ok((await contact()).optedOutAt);
  assert.equal(await replies(), 1);
  await assert.rejects(template(), /opted out/);
  await sendTextMessage({ organizationId, phoneNumberId: phoneNumber.phoneNumberId, to: waId, text: "answer" });

  await receive("start", 2);
  assert.equal((await contact()).optedOutAt, null);
  assert.ok((await contact()).optedInAt);
  await template();
});
