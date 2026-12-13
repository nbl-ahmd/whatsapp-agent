import test, { after } from "node:test";
import assert from "node:assert/strict";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { sendTextMessage } from "../src/services/messages/outbound.js";
import { handleWhatsAppWebhook } from "../src/services/webhooks/process.js";
import { createAccount } from "../src/services/whatsapp/accounts.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";
const suffix = Math.random().toString(36).slice(2, 8);

after(async () => {
  await prisma.$disconnect();
});

async function setup(t, tag) {
  const organization = await prisma.organization.create({
    data: { name: "Blocked Org", slug: `wa-block-${tag}-${suffix}` },
  });
  t.after(() => prisma.organization.delete({ where: { id: organization.id } }));
  const number = await createAccount({
    organizationId: organization.id,
    name: tag,
    phoneNumberId: `PN_${tag}_${suffix}`,
    displayPhoneNumber: "+91 00000 00001",
    accessToken: "EAAG-test",
  });
  return { organization, number };
}

test("a send addressed by record id reaches Meta with the Meta phone number id", async (t) => {
  const { organization, number } = await setup(t, "ID");
  const original = globalThis.fetch;
  t.after(() => (globalThis.fetch = original));
  let requested;
  globalThis.fetch = async (input) => {
    requested = new URL(input).pathname;
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${suffix}` }] }), {
      headers: { "content-type": "application/json" },
    });
  };

  await sendTextMessage({
    organizationId: organization.id,
    phoneNumberId: number.id,
    to: "15550001111",
    text: "hi",
  });
  assert.ok(requested.endsWith(`/${number.phoneNumberId}/messages`), requested);
});

test("a blocked number is never messaged and its webhooks are not stored", async (t) => {
  const { organization, number } = await setup(t, "BL");
  env.meta.blockedNumbers = "910000000001";
  t.after(() => (env.meta.blockedNumbers = ""));

  await assert.rejects(
    sendTextMessage({
      organizationId: organization.id,
      phoneNumberId: number.id,
      to: "15550001111",
      text: "hi",
    }),
    /blocked/,
  );

  const payload = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba",
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: number.phoneNumberId },
              messages: [
                { id: `wamid.in.${suffix}`, from: "15550001111", type: "text", text: { body: "x" } },
              ],
            },
          },
        ],
      },
    ],
  };
  const result = await handleWhatsAppWebhook({ rawBody: JSON.stringify(payload), payload });
  assert.equal(result.processed, 0);
  assert.equal(await prisma.message.count({ where: { organizationId: organization.id } }), 0);
  assert.equal(await prisma.webhookEvent.count({ where: { organizationId: organization.id } }), 0);
});
