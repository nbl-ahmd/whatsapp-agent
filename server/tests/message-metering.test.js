import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { createCampaign, scheduleCampaign, startCampaign, startScheduledCampaign } from "../src/services/campaigns/service.js";
import { messagesFree } from "../src/services/billing/guard.js";
import { getMetaMessages } from "../src/services/billing/meta-messages.js";
import { assertWithinPlan, getPlanUsage } from "../src/services/plans/index.js";
import { processMessageStatus } from "../src/services/webhooks/process.js";

const run = Math.random().toString(36).slice(2, 8);
let count = 0;

after(async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `meter-${run}` } } });
  await prisma.$disconnect();
});

async function shop({ limits = {} } = {}) {
  count += 1;
  const tag = `${run}-${count}`;
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Shop", slug: `meter-${tag}`, billing: { create: { limits } } },
  });
  const account = await prisma.whatsAppAccount.create({ data: { organizationId, name: "a" } });
  const phoneNumber = await prisma.whatsAppPhoneNumber.create({
    data: { organizationId, whatsappAccountId: account.id, phoneNumberId: `meter-pn-${tag}`, displayPhoneNumber: "+15550199", status: "CONNECTED", providerMode: "simulator" },
  });
  let n = 0;
  const contact = async (data = {}) => {
    n += 1;
    const person = await prisma.contact.create({ data: { organizationId, waId: `1555${count}00${n}`, ...data } });
    const chat = await prisma.conversation.create({ data: { organizationId, contactId: person.id, phoneNumberId: phoneNumber.id } });
    const message = (values = {}) => {
      n += 1;
      return prisma.message.create({
        data: { organizationId, contactId: person.id, conversationId: chat.id, phoneNumberId: phoneNumber.id, direction: "outbound", status: "sent", externalMessageId: `m-${tag}-${n}`, ...values },
      });
    };
    return { ...person, message };
  };
  const used = async (key) => (await getPlanUsage(organizationId)).items.find((item) => item.key === key).used;
  return { organizationId, phoneNumber, contact, used };
}

const report = (phoneNumber, message, status, pricing) =>
  processMessageStatus({ phoneNumber, status: { id: message.externalMessageId, status, timestamp: "1790000000", ...(pricing ? { pricing } : {}) } });

test("Meta's price group is kept, also from a report that arrives late", async () => {
  const { organizationId, phoneNumber, contact } = await shop();
  const person = await contact();
  const [late, ad, promo] = [await person.message(), await person.message(), await person.message()];
  await report(phoneNumber, late, "read");
  await report(phoneNumber, late, "sent", { category: "service", type: "regular" });
  await report(phoneNumber, ad, "sent", { category: "service", type: "free_entry_point" });
  await report(phoneNumber, promo, "delivered", { category: "marketing", type: "regular" });
  await report(phoneNumber, promo, "read");

  const stored = await prisma.message.findUnique({ where: { id: late.id } });
  assert.deepEqual([stored.status, stored.pricingCategory, stored.pricingType], ["read", "service", "regular"]);
  const counted = await getMetaMessages({ organizationId });
  assert.deepEqual(counted.categories.sort((a, b) => a.category.localeCompare(b.category)), [
    { category: "marketing", charged: 1, free: 0 },
    { category: "service", charged: 1, free: 1 },
  ]);
  assert.deepEqual(counted.replies, [{ number: "+15550199", sent: 1 }]);
});

test("one business cannot change the delivery state of another's message", async () => {
  const victim = await shop();
  const attacker = await shop();
  const message = await (await victim.contact()).message();
  assert.equal(await report(attacker.phoneNumber, message, "failed", { category: "marketing", type: "regular" }), null);
  const stored = await prisma.message.findUnique({ where: { id: message.id } });
  assert.deepEqual([stored.status, stored.pricingCategory], ["sent", null]);
});

test("active contacts are people, counted once, and never stop a message", async () => {
  const { organizationId, contact, used } = await shop({ limits: { activeContacts: 1 } });
  const [a, b, old, failed] = [await contact(), await contact(), await contact(), await contact()];
  await a.message();
  await a.message({ direction: "inbound", status: "received" });
  await b.message({ direction: "inbound", status: "received" });
  await old.message({ origin: "history" });
  await failed.message({ status: "failed" });
  assert.equal(await used("activeContacts"), 2);
  await assertWithinPlan(organizationId, "monthlyMessages");
});

test("a broadcast larger than what is left is refused before anyone gets it", async () => {
  const { organizationId, phoneNumber, contact } = await shop({ limits: { monthlyMessages: 3 } });
  for (let i = 0; i < 2; i += 1) await contact({ optedInAt: new Date() });
  const make = () => createCampaign({ organizationId, data: { name: "Sale", phoneNumberId: phoneNumber.phoneNumberId, templateName: "promo" } });
  const [first, second] = [await make(), await make()];
  await startCampaign({ organizationId, campaignId: first.id, expected: 2 });
  // Two of the three are promised to the first one, though nothing was sent yet.
  assert.equal(await messagesFree(organizationId), 1);
  await assert.rejects(startCampaign({ organizationId, campaignId: second.id, expected: 2 }), /2 people, but your plan has 1 messages left/);
  assert.equal(await prisma.campaignRecipient.count({ where: { campaignId: second.id } }), 0);
});

test("a scheduled broadcast that no longer fits is cancelled whole", async () => {
  const { organizationId, phoneNumber, contact } = await shop({ limits: { monthlyMessages: 2 } });
  const people = [await contact({ optedInAt: new Date() }), await contact({ optedInAt: new Date() })];
  const campaign = await createCampaign({ organizationId, data: { name: "Sale", phoneNumberId: phoneNumber.phoneNumberId, templateName: "promo" } });
  await scheduleCampaign({ organizationId, campaignId: campaign.id, expected: 2, sendAt: new Date(Date.now() + 3_600_000).toISOString() });
  await people[0].message();
  await startScheduledCampaign({ organizationId, campaignId: campaign.id });
  assert.equal((await prisma.campaign.findUnique({ where: { id: campaign.id } })).status, "cancelled");
  assert.equal(await prisma.campaignRecipient.count({ where: { campaignId: campaign.id } }), 0);
  assert.equal(await prisma.auditLog.count({ where: { organizationId, action: "campaign.cancelled" } }), 1);
});
