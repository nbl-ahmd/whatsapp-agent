import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { sendToConversation } from "../src/services/messages/outbound.js";
import { createAccount, listPhoneNumbers, removePhoneNumber } from "../src/services/whatsapp/accounts.js";
import { simulateInboundMessage } from "../src/services/whatsapp/testing.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";
const suffix = Math.random().toString(36).slice(2, 8);

after(async () => {
  await prisma.$disconnect();
});

test("disconnecting keeps the chats and frees the number for another business", async (t) => {
  const [first, second] = await Promise.all(
    ["a", "b"].map((tag) =>
      prisma.organization.create({ data: { name: "Disconnect Org", slug: `wa-disc-${tag}-${suffix}` } }),
    ),
  );
  t.after(async () => {
    const ids = [first.id, second.id];
    await prisma.webhookEvent.deleteMany({ where: { organizationId: { in: ids } } });
    await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  });

  const details = {
    name: "Number",
    phoneNumberId: `sim_disc_${suffix}`,
    displayPhoneNumber: "+1 555 000 8888",
    providerMode: "simulator",
  };
  const number = await createAccount({ organizationId: first.id, ...details });
  await simulateInboundMessage({
    organizationId: first.id,
    phoneNumberId: number.id,
    from: "15550001111",
    text: "keep me",
  });
  const where = { organizationId: first.id };
  const messages = await prisma.message.count({ where });
  assert.ok(messages > 0);

  await removePhoneNumber({ organizationId: first.id, id: number.id });

  assert.equal((await listPhoneNumbers({ organizationId: first.id })).length, 0);
  assert.ok((await prisma.message.count({ where })) >= messages);
  assert.ok(await prisma.message.findFirst({ where: { ...where, text: "keep me" } }));
  const conversation = await prisma.conversation.findFirst({ where, include: { contact: true } });
  assert.equal(conversation.phoneNumberId, null);

  await assert.rejects(
    async () =>
      sendToConversation({
        organizationId: first.id,
        conversation,
        contact: conversation.contact,
        text: "hello",
        typedByPerson: true,
      }),
    /was disconnected/,
  );

  const moved = await createAccount({ organizationId: second.id, ...details });
  assert.equal(moved.phoneNumberId, details.phoneNumberId);
  assert.equal(await prisma.conversation.count({ where: { organizationId: second.id } }), 0);
});
