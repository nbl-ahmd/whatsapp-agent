import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { createAutomation } from "../src/services/automation/index.js";
import { handleWhatsAppWebhook } from "../src/services/webhooks/process.js";
import { processInboundEvent } from "../src/services/workers/index.js";

const slug = `flows-${Math.random().toString(36).slice(2, 8)}`;

after(async () => {
  await prisma.organization.deleteMany({ where: { slug } });
  await prisma.$disconnect();
});

test("a submitted Flow is answered once, and medical text goes to a person", async () => {
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Flows", slug },
  });
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "sim", status: "ACTIVE" },
  });
  const phoneNumberId = `${slug}-pn`;
  await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId,
      displayPhoneNumber: "+15550188",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  await createAutomation({
    organizationId,
    name: "Callback",
    trigger: "FLOW_COMPLETED",
    conditions: [],
    actions: [{ type: "send_message", text: "We will call you" }],
    isActive: true,
  });

  async function submit(waId, answers) {
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: phoneNumberId },
                messages: [
                  {
                    from: waId,
                    id: `wamid.${slug}.${waId}`,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "interactive",
                    interactive: {
                      type: "nfm_reply",
                      nfm_reply: { name: "flow", response_json: JSON.stringify(answers) },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    await handleWhatsAppWebhook({ rawBody: JSON.stringify(payload), payload, headers: {} });
    const jobs = await prisma.job.findMany({
      where: { organizationId, payload: { path: ["contactId"], not: "" } },
      orderBy: { createdAt: "asc" },
    });
    const contact = await prisma.contact.findFirst({ where: { organizationId, waId } });
    // A first contact also raises CONVERSATION_STARTED, which is expected here.
    const mine = jobs.filter(
      (job) => job.payload.contactId === contact.id && job.payload.type !== "CONVERSATION_STARTED",
    );
    assert.deepEqual(
      mine.map((job) => job.payload.type),
      ["FLOW_COMPLETED"],
    );
    const result = await processInboundEvent(mine[0].payload);
    const sent = await prisma.message.findMany({
      where: { organizationId, contactId: contact.id, direction: "outbound" },
    });
    return { result, texts: sent.map((message) => message.text) };
  }

  const ordinary = await submit("15550018", { name: "Asha", time: "morning" });
  assert.deepEqual(ordinary.texts, ["We will call you"]);

  const medical = await submit("15550019", { name: "Ravi", note: "which medicine for fever" });
  assert.equal(medical.result.ai.skipped, "medical-handoff");
  assert.equal(medical.texts.length, 1);
  assert.match(medical.texts[0], /medical questions/);
});
