import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import {
  createCampaign,
  scheduleCampaign,
  startScheduledCampaign,
} from "../src/services/campaigns/service.js";
import { cancelReminder, createReminder, sendReminder } from "../src/services/reminders/service.js";

const slug = `remind-${Math.random().toString(36).slice(2, 8)}`;

after(async () => {
  await prisma.organization.deleteMany({ where: { slug } });
  await prisma.$disconnect();
});

test("reminders and scheduled campaigns wait for their time and send once", async () => {
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Reminders", slug },
  });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "sim", status: "ACTIVE" },
  });
  const { phoneNumberId } = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `${slug}-pn`,
      displayPhoneNumber: "+15550144",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  const contact = await prisma.contact.create({
    data: { organizationId, waId: "15550009", optedInAt: new Date() },
  });
  const sendAt = new Date(Date.now() + 3_600_000).toISOString();
  const remind = (data) =>
    createReminder({ organizationId, contactId: contact.id, data: { phoneNumberId, sendAt, ...data } });
  const stored = (id) => prisma.reminder.findUnique({ where: { id } });

  await assert.rejects(remind({ text: "x", sendAt: new Date(0).toISOString() }), /next year/);

  const text = await remind({ text: "hi" });
  const job = await prisma.job.findUnique({ where: { dedupeKey: `reminder:${text.id}` } });
  assert.equal(job.runAt.toISOString(), sendAt);
  await sendReminder(job.payload);
  assert.equal((await stored(text.id)).status, "skipped");

  const template = await remind({ type: "template", templateName: "due" });
  const payload = { organizationId, reminderId: template.id };
  await sendReminder(payload);
  await sendReminder(payload);
  assert.equal((await stored(template.id)).status, "sent");

  const cancelled = await remind({ type: "template", templateName: "due" });
  await cancelReminder({ organizationId, reminderId: cancelled.id });
  await sendReminder({ organizationId, reminderId: cancelled.id });
  assert.equal(await prisma.message.count({ where: { organizationId } }), 1);

  const campaign = await createCampaign({
    organizationId,
    data: { name: "Later", phoneNumberId, templateName: "promo" },
  });
  await scheduleCampaign({ organizationId, campaignId: campaign.id, sendAt, expected: 1 });
  const start = await prisma.job.findUnique({
    where: { dedupeKey: `campaign-start:${campaign.id}` },
  });
  assert.equal(start.runAt.toISOString(), sendAt);
  await startScheduledCampaign(start.payload);
  await startScheduledCampaign(start.payload);
  assert.equal(await prisma.campaignRecipient.count({ where: { campaignId: campaign.id } }), 1);
});
