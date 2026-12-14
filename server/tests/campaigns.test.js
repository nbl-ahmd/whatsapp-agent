import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import {
  createCampaign,
  listCampaigns,
  sendToRecipient,
  startCampaign,
} from "../src/services/campaigns/service.js";

const slug = `campaign-${Math.random().toString(36).slice(2, 8)}`;

after(async () => {
  await prisma.organization.deleteMany({ where: { slug } });
  await prisma.$disconnect();
});

test("only opted-in contacts are sent to, once each, with consent rechecked", async () => {
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Campaigns", slug },
  });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "sim", status: "ACTIVE" },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `${slug}-pn`,
      displayPhoneNumber: "+15550133",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  const contact = (waId, data) =>
    prisma.contact.create({ data: { organizationId, waId, ...data } });
  const now = new Date();
  await contact("15550001", { optedInAt: now });
  const leaving = await contact("15550002", { optedInAt: now });
  await contact("15550003", {});
  await contact("15550004", { optedOutAt: now });

  const campaign = await createCampaign({
    organizationId,
    data: { name: "Hello", phoneNumberId: number.phoneNumberId, templateName: "promo" },
  });
  assert.equal((await listCampaigns({ organizationId }))[0].audience, 2);
  await assert.rejects(
    startCampaign({ organizationId, campaignId: campaign.id, expected: 4 }),
    /audience is now 2/,
  );
  await startCampaign({ organizationId, campaignId: campaign.id, expected: 2 });
  await assert.rejects(
    startCampaign({ organizationId, campaignId: campaign.id, expected: 2 }),
    /already been started/,
  );

  await prisma.contact.update({ where: { id: leaving.id }, data: { optedOutAt: now } });
  const jobs = await prisma.job.findMany({ where: { organizationId } });
  assert.equal(jobs.length, 2);
  for (const job of [...jobs, ...jobs]) await sendToRecipient(job.payload);

  const [result] = await listCampaigns({ organizationId });
  assert.equal(result.status, "sent");
  assert.deepEqual(result.counts, { sent: 1, skipped: 1 });
  assert.equal(await prisma.message.count({ where: { organizationId } }), 1);
});
