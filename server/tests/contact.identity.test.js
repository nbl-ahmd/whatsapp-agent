import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { upsertContact } from "../src/services/contacts/service.js";
import { sendMessage, sendToConversation } from "../src/services/messages/outbound.js";
import { deleteContactData, findContacts } from "../src/services/privacy/index.js";
import { createReminder, sendReminder } from "../src/services/reminders/service.js";
import { handleWhatsAppWebhook } from "../src/services/webhooks/process.js";
import { processInboundEvent } from "../src/services/workers/index.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";

const rand = () => Math.random().toString(36).slice(2, 10);
const userId = () => `IN.${rand()}${rand()}`;
const phone = () => `9198${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

after(() => prisma.$disconnect());

async function business(t, { providerMode = "simulator" } = {}) {
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Identity Org", slug: `identity-${rand()}`, plan: "unlimited" },
  });
  t.after(async () => {
    await prisma.webhookEvent.deleteMany({ where: { organizationId } });
    await prisma.organization.delete({ where: { id: organizationId } });
  });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "acct", status: "ACTIVE", accessToken: encryptSecret("test-token") },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `identity-${rand()}`,
      displayPhoneNumber: "+15550100",
      status: "CONNECTED",
      providerMode,
    },
  });
  return { organizationId, number };
}

function deliver({ number }, value) {
  const payload = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA",
        changes: [
          {
            field: "messages",
            value: { messaging_product: "whatsapp", metadata: { phone_number_id: number.phoneNumberId }, ...value },
          },
        ],
      },
    ],
  };
  return handleWhatsAppWebhook({ rawBody: JSON.stringify({ ...payload, nonce: rand() }), payload, headers: {} });
}

/** A message as Meta sends it: ids that are not known are left out. */
async function write(org, { from, user, name = "Asha", text = "Hello", contacts }) {
  const id = `wamid.${rand()}${rand()}`;
  const result = await deliver(org, {
    contacts: contacts ?? [
      { profile: { name }, ...(from ? { wa_id: from } : {}), ...(user ? { user_id: user } : {}) },
    ],
    messages: [
      {
        ...(from ? { from } : {}),
        ...(user ? { from_user_id: user } : {}),
        id,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: "text",
        text: { body: text },
      },
    ],
  });
  return { ...result, message: await prisma.message.findUnique({ where: { externalMessageId: id } }) };
}

const contactsOf = ({ organizationId }) =>
  prisma.contact.findMany({ where: { organizationId }, orderBy: { createdAt: "asc" } });

test("two customers without numbers stay two people with two chats", async (t) => {
  const org = await business(t);
  const [asha, ravi] = [userId(), userId()];
  const first = await write(org, { user: asha, name: "Asha" });
  const second = await write(org, { user: ravi, name: "Ravi" });
  const again = await write(org, { user: asha, name: "Asha" });

  assert.notEqual(first.message.contactId, second.message.contactId);
  assert.notEqual(first.message.conversationId, second.message.conversationId);
  assert.equal(again.message.conversationId, first.message.conversationId);
  const contacts = await contactsOf(org);
  assert.deepEqual(contacts.map((contact) => [contact.whatsappUserId, contact.waId, contact.phone]), [
    [asha, null, null],
    [ravi, null, null],
  ]);
});

test("a known phone contact is linked, and found again once the number is hidden", async (t) => {
  const org = await business(t);
  const [from, user] = [phone(), userId()];
  const before = await write(org, { from });
  await write(org, { from, user });
  const hidden = await write(org, { user });

  assert.equal(hidden.message.contactId, before.message.contactId);
  assert.equal(hidden.message.conversationId, before.message.conversationId);
  const [contact, ...others] = await contactsOf(org);
  assert.equal(others.length, 0);
  assert.deepEqual([contact.waId, contact.whatsappUserId], [from, user]);
});

test("a delivery report links the person we wrote to", async (t) => {
  const org = await business(t);
  const [to, user] = [phone(), userId()];
  const sent = await sendMessage({ ...org, phoneNumberId: org.number.id, to, text: "Hi" });
  const report = (ids) =>
    deliver(org, { statuses: [{ id: sent.message.externalMessageId, status: "delivered", timestamp: "1750030073", ...ids }] });

  await report({ recipient_id: "120363", recipient_user_id: userId(), recipient_type: "group" });
  await report({ recipient_id: phone(), recipient_user_id: userId() });
  assert.equal((await contactsOf(org))[0].whatsappUserId, null);

  await report({ recipient_id: to, recipient_user_id: user });
  const hidden = await write(org, { user });
  assert.equal(hidden.message.contactId, sent.contact.id);
  assert.equal((await contactsOf(org)).length, 1);
});

test("another business is never matched, by either id", async (t) => {
  const [one, two] = [await business(t), await business(t)];
  const [from, user] = [phone(), userId()];
  const mine = await write(one, { from, user });
  const theirs = await write(two, { user });
  const theirsToo = await write(two, { from });

  assert.notEqual(theirs.message.contactId, mine.message.contactId);
  assert.notEqual(theirsToo.message.contactId, mine.message.contactId);
  // Nothing in the second business says these two are one person.
  assert.equal((await contactsOf(two)).length, 2);
  assert.equal((await contactsOf(one)).length, 1);
  await assert.rejects(
    sendMessage({ organizationId: two.organizationId, phoneNumberId: two.number.id, contactId: mine.message.contactId, text: "Hi" }),
    /Contact not found/,
  );
});

test("a message without any id is kept as an event and creates nobody", async (t) => {
  const org = await business(t);
  const contacts = [{ profile: { name: "Someone" } }, { profile: { name: "Else" }, wa_id: phone(), user_id: userId() }];
  for (const list of [contacts, [contacts[1]], []]) {
    const { message, processed, errors } = await write(org, { contacts: list });
    assert.deepEqual([message, processed, errors], [null, 0, []]);
  }
  assert.equal((await contactsOf(org)).length, 0);
  const events = await prisma.webhookEvent.findMany({ where: { organizationId: org.organizationId } });
  assert.deepEqual(events.map((event) => event.status), ["ignored", "ignored", "ignored"]);

  for (const ids of [{}, { waId: "" }, { waId: "+" }, { waId: null, whatsappUserId: "" }]) {
    await assert.rejects(upsertContact({ organizationId: org.organizationId, ...ids }), /is required/);
  }
  await assert.rejects(sendMessage({ ...org, phoneNumberId: org.number.id, to: "+", text: "Hi" }), /is required/);
});

test("a contact left over with an empty id is never matched again", async (t) => {
  const org = await business(t);
  const old = await prisma.contact.create({ data: { organizationId: org.organizationId, waId: "", phone: "" } });
  const { message } = await write(org, { user: userId() });
  assert.notEqual(message.contactId, old.id);
  await assert.rejects(
    sendMessage({ ...org, phoneNumberId: org.number.id, contactId: old.id, text: "Hi" }),
    /no WhatsApp number/,
  );
});

test("someone known twice becomes one contact, and nothing of theirs is lost", async (t) => {
  const org = await business(t);
  const { organizationId } = org;
  const [from, user] = [phone(), userId()];
  const byPhone = await write(org, { from, text: "From my number" });
  const byUser = await write(org, { user, text: "From my username" });
  await prisma.conversation.update({
    where: { id: byPhone.message.conversationId },
    data: { mode: "human", status: "pending", variables: { handoff: { reason: "Asked for a person", at: "2027-01-01" } } },
  });
  await prisma.contact.update({ where: { id: byPhone.message.contactId }, data: { tags: ["vip"], optedInAt: new Date() } });
  await prisma.contact.update({ where: { id: byUser.message.contactId }, data: { tags: ["new"], optedOutAt: new Date() } });
  await prisma.booking.create({
    data: {
      organizationId,
      contactId: byUser.message.contactId,
      conversationId: byUser.message.conversationId,
      reference: rand(),
      serviceKey: "room",
      serviceName: "Room",
      kind: "stay",
      startAt: new Date(),
      endAt: new Date(),
    },
  });
  const theirs = { organizationId, contactId: byUser.message.contactId };
  await prisma.flowSubmission.create({
    data: { ...theirs, conversationId: byUser.message.conversationId, token: rand(), answers: { size: "M" }, completedAt: new Date() },
  });
  await prisma.adClick.create({
    data: { ...theirs, whatsappAccountId: org.number.whatsappAccountId, messageId: byUser.message.id, adId: "ad", at: new Date() },
  });
  const campaign = await prisma.campaign.create({
    data: { organizationId, name: "Offer", phoneNumberId: org.number.phoneNumberId, templateName: "offer", language: "en_US" },
  });
  await prisma.campaignRecipient.createMany({
    data: [byPhone, byUser].map(({ message }) => ({ campaignId: campaign.id, contactId: message.contactId })),
  });

  const both = await write(org, { from, user, text: "Both" });

  const [contact, ...others] = await contactsOf(org);
  assert.equal(others.length, 0);
  assert.equal(contact.id, byPhone.message.contactId);
  assert.deepEqual([contact.waId, contact.whatsappUserId, contact.tags.sort()], [from, user, ["new", "vip"]]);
  assert.ok(contact.optedOutAt);
  assert.equal(contact.optedInAt, null);

  const chats = await prisma.conversation.findMany({ where: { organizationId }, include: { messages: true } });
  assert.equal(chats.length, 1);
  assert.equal(chats[0].id, both.message.conversationId);
  assert.equal(chats[0].mode, "human");
  assert.equal(chats[0].variables.handoff.reason, "Asked for a person");
  assert.deepEqual(chats[0].messages.map(({ text }) => text).sort(), ["Both", "From my number", "From my username"]);
  const booking = await prisma.booking.findFirst({ where: { organizationId } });
  assert.deepEqual([booking.contactId, booking.conversationId], [contact.id, chats[0].id]);
  const answers = await prisma.flowSubmission.findFirst({ where: { organizationId } });
  assert.deepEqual([answers?.contactId, answers?.conversationId], [contact.id, chats[0].id]);
  assert.equal((await prisma.adClick.findFirst({ where: { organizationId } }))?.contactId, contact.id);
  assert.equal(await prisma.campaignRecipient.count({ where: { campaignId: campaign.id } }), 1);
  // Work that was waiting follows too.
  const jobs = await prisma.job.findMany({ where: { organizationId, topic: "webhook.event" } });
  assert.ok(jobs.length >= 3);
  for (const { payload } of jobs) {
    assert.deepEqual([payload.contactId, payload.conversationId], [contact.id, chats[0].id]);
  }
});

test("a message saved while two contacts are joined is not lost", async (t) => {
  const org = await business(t);
  const { organizationId } = org;
  const [from, user] = [phone(), userId()];
  const byPhone = await write(org, { from });
  const byUser = await write(org, { user });
  const { contactId, conversationId } = byUser.message;

  let saved;
  let joining;
  await prisma.$transaction(async (tx) => {
    saved = await tx.message.create({
      data: { organizationId, contactId, conversationId, direction: "inbound", text: "At the same moment" },
    });
    await tx.contact.update({ where: { id: contactId }, data: { optedOutAt: new Date() } });
    joining = write(org, { from, user });
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  assert.deepEqual((await joining).errors, []);
  const message = await prisma.message.findUnique({ where: { id: saved.id } });
  assert.equal(message?.contactId, byPhone.message.contactId);
  const [contact, ...others] = await contactsOf(org);
  assert.equal(others.length, 0);
  assert.ok(contact.optedOutAt);

  // Work queued with the old ids still finds the chat.
  await processInboundEvent({ type: "MESSAGE_RECEIVED", organizationId, contactId, conversationId, messageId: saved.id, consent: "out" });
  assert.equal(await prisma.message.count({ where: { contactId: contact.id, direction: "outbound" } }), 1);
});

test("a number that comes back with another user id is a new person", async (t) => {
  const org = await business(t);
  const [from, first, second] = [phone(), userId(), userId()];
  const old = await write(org, { from, user: first });
  await prisma.contact.update({ where: { id: old.message.contactId }, data: { optedOutAt: new Date() } });
  const fresh = await write(org, { from, user: second });

  assert.notEqual(fresh.message.contactId, old.message.contactId);
  assert.notEqual(fresh.message.conversationId, old.message.conversationId);
  const [before, now] = await contactsOf(org);
  assert.deepEqual([before.waId, before.whatsappUserId], [null, first]);
  assert.deepEqual([now.waId, now.whatsappUserId], [from, second]);
  assert.ok(now.optedOutAt, "stop was said from this number");
});

test("a changed number keeps the chat and frees the old number", async (t) => {
  const org = await business(t);
  const [oldPhone, newPhone, before, after_, later] = [phone(), phone(), userId(), userId(), userId()];
  const first = await write(org, { from: oldPhone, user: before });
  const notice = (system, from) =>
    deliver(org, { messages: [{ ...(from ? { from } : {}), id: `wamid.${rand()}`, timestamp: "1750030073", type: "system", system }] });

  await notice({ type: "user_changed_number", wa_id: newPhone, user_id: after_, previous_user_id: before }, oldPhone);
  let contact = await prisma.contact.findUnique({ where: { id: first.message.contactId } });
  assert.deepEqual([contact.waId, contact.phone, contact.whatsappUserId], [newPhone, newPhone, after_]);
  assert.equal((await write(org, { from: newPhone, user: after_ })).message.conversationId, first.message.conversationId);
  assert.notEqual((await write(org, { from: oldPhone, user: userId() })).message.contactId, contact.id);

  // The new number is not shared, so the one we have is no longer theirs.
  await notice({ type: "user_changed_user_id", user_id: later, previous_user_id: after_ });
  contact = await prisma.contact.findUnique({ where: { id: contact.id } });
  assert.deepEqual([contact.waId, contact.whatsappUserId], [null, later]);
  // Notices are not chat messages.
  assert.equal(await prisma.message.count({ where: { contactId: contact.id } }), 2);
});

test("first messages arriving together make one contact", async (t) => {
  const org = await business(t);
  const [from, user] = [phone(), userId()];
  const all = await Promise.all([{ user }, { from, user }, { user }, { from, user }].map((ids) => write(org, ids)));
  assert.deepEqual(all.flatMap(({ errors }) => errors), []);
  const contacts = await contactsOf(org);
  assert.equal(contacts.length, 1);
  assert.deepEqual([contacts[0].waId, contacts[0].whatsappUserId], [from, user]);
});

test("replies and reminders reach someone who has only a user id", async (t) => {
  const org = await business(t, { providerMode: "meta" });
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return Response.json({ messages: [{ id: `wamid.${rand()}` }] });
  });
  const [from, user] = [phone(), userId()];
  const { message } = await write(org, { user });
  const conversation = await prisma.conversation.findUnique({ where: { id: message.conversationId }, include: { contact: true } });
  const reply = (extra) =>
    sendToConversation({ organizationId: org.organizationId, conversation, contact: conversation.contact, ...extra });

  await reply({ text: "Hello" });
  await reply({ text: "Which?", choices: ["One", "Two"] });
  await reply({ type: "image", media: { link: "https://example.test/a.png" } });
  await reply({ type: "document", media: { link: "https://example.test/a.pdf" } });
  await reply({ type: "audio", media: { link: "https://example.test/a.ogg" } });
  await reply({ type: "location", location: { latitude: 1, longitude: 2 } });
  await reply({ type: "template", template: { name: "hello" } });
  const reminder = await createReminder({
    organizationId: org.organizationId,
    contactId: message.contactId,
    data: { phoneNumberId: org.number.phoneNumberId, text: "Tomorrow", sendAt: new Date(Date.now() + 3_600_000).toISOString() },
  });
  await sendReminder({ organizationId: org.organizationId, reminderId: reminder.id });
  await sendMessage({ ...org, phoneNumberId: org.number.id, to: user, text: "By id" });

  assert.equal(sent.length, 9);
  for (const body of sent) {
    assert.equal(body.recipient, user);
    assert.equal("to" in body, false);
  }
  assert.equal((await contactsOf(org)).length, 1);

  // With a number as well, the number is used and the id is left out.
  await write(org, { from, user });
  await reply({ text: "Now by number" });
  assert.deepEqual([sent.at(-1).to, "recipient" in sent.at(-1)], [from, false]);
});

test("a deletion request also finds people without a number", async (t) => {
  const org = await business(t);
  const [user, other] = [userId(), userId()];
  await write(org, { user });
  await write(org, { user: other });
  const [contact] = await findContacts({ value: user, organizationId: org.organizationId });
  await deleteContactData({ organizationId: org.organizationId, contactId: contact.id });
  const events = await prisma.webhookEvent.findMany({ where: { organizationId: org.organizationId } });
  assert.equal(events.length, 1);
  assert.ok(JSON.stringify(events[0].payload).includes(other));
});
