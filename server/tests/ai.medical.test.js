import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { runAgentForConversation } from "../src/services/ai/agent.js";
import { isMedicalQuestion, MEDICAL_REPLY } from "../src/services/ai/medical.js";

const slug = `medical-${Math.random().toString(36).slice(2, 8)}`;

after(async () => {
  await prisma.organization.deleteMany({ where: { slug } });
  await prisma.$disconnect();
});

test("the word list catches medical questions and leaves ordinary ones", () => {
  for (const text of [
    "Which medicine should I take?",
    "is 2 TABLETS too much",
    "I have a fever since yesterday",
    "side-effects?",
    "thalavedana und",
    "പനിക്ക് എന്ത് കഴിക്കണം",
  ]) {
    assert.equal(isMedicalQuestion(text), true, text);
  }
  for (const text of ["What time do you open?", "I want a refund", "nice painting", "", null]) {
    assert.equal(isMedicalQuestion(text), false, String(text));
  }
});

test("a medical question is handed to a human once, without asking the model", async () => {
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Medical", slug },
  });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "sim", status: "ACTIVE" },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `${slug}-pn`,
      displayPhoneNumber: "+15550166",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  await prisma.aIAgent.create({ data: { organizationId, name: "Support", isActive: true } });
  const contact = await prisma.contact.create({ data: { organizationId, waId: "15550016" } });
  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, phoneNumberId: number.id },
  });
  const inbound = await prisma.message.create({
    data: {
      organizationId,
      contactId: contact.id,
      conversationId: conversation.id,
      phoneNumberId: number.id,
      direction: "inbound",
      type: "text",
      text: "what dose of paracetamol for my child?",
    },
  });

  const run = () =>
    runAgentForConversation({
      organizationId,
      conversationId: conversation.id,
      triggerMessageId: inbound.id,
    });
  await run();
  await run();

  const sent = await prisma.message.findMany({
    where: { organizationId, direction: "outbound" },
  });
  assert.deepEqual(
    sent.map((message) => message.text),
    [MEDICAL_REPLY],
  );
  const after = await prisma.conversation.findUnique({ where: { id: conversation.id } });
  assert.equal(after.mode, "human");
});

test("Malayalam words that only look medical are left to the AI", () => {
  for (const word of ["കമ്പനി", "ചുമ്മാ", "ചുമതല"]) assert.equal(isMedicalQuestion(word), false, word);
  for (const word of ["പനി", "ഡെങ്കിപ്പനി", "ചുമ", "ചുമയും", "തലവേദന"]) assert.equal(isMedicalQuestion(word), true, word);
});
