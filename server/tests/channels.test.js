import test, { after } from "node:test";
import assert from "node:assert/strict";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { runAgentForConversation } from "../src/services/ai/agent.js";
import {
  createAutomation,
  runAutomationsForEvent,
  testAutomation,
  updateAutomation,
} from "../src/services/automation/index.js";
import { getChannelSwitches, updateChannelSwitches } from "../src/services/channels/index.js";
import { getOnboarding, dismissOnboarding, recordAiTest } from "../src/services/onboarding/index.js";
import { registerOrganization } from "../src/services/auth/service.js";
import { requestIncludedAi } from "../src/services/organizations/service.js";
import { updateCredentialSettings } from "../src/services/settings/index.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";
const slug = `channels-${Math.random().toString(36).slice(2, 8)}`;
const emails = [];

after(async () => {
  await prisma.organization.deleteMany({
    where: { OR: [{ slug: { startsWith: slug } }, { users: { some: { email: { in: emails } } } }] },
  });
  await prisma.$disconnect();
});

async function chat(label, { providerMode = "simulator", text = "hello" } = {}) {
  const { id: organizationId } = await prisma.organization.create({
    data: { name: "Channels", slug: `${slug}-${label}` },
  });
  const account = await prisma.whatsAppAccount.create({ data: { organizationId, name: "sim" } });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `${slug}-${label}`,
      displayPhoneNumber: "+15550101",
      status: "CONNECTED",
      providerMode,
    },
  });
  await prisma.aIAgent.create({ data: { organizationId, name: "Support", isActive: true } });
  const contact = await prisma.contact.create({ data: { organizationId, waId: "15550102" } });
  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, phoneNumberId: number.id },
  });
  const say = (body) =>
    prisma.message.create({
      data: {
        organizationId,
        contactId: contact.id,
        conversationId: conversation.id,
        phoneNumberId: number.id,
        direction: "inbound",
        type: "text",
        text: body,
        timestamp: new Date(),
      },
    });
  await say(text);
  const sent = () => prisma.message.count({ where: { organizationId, direction: "outbound" } });
  return { organizationId, conversationId: conversation.id, contactId: contact.id, say, sent };
}

test("switches start on, and turning AI off silences it but not the medical hand-off", async () => {
  const { organizationId, conversationId, say, sent } = await chat("ai");
  assert.deepEqual(await getChannelSwitches({ organizationId, channel: "whatsapp" }), {
    ai: true,
    automations: true,
    // Costs extra, so it waits to be chosen.
    voiceReplies: false,
    calls: false,
  });

  await updateChannelSwitches({ organizationId, channel: "whatsapp", data: { ai: false } });
  const run = () => runAgentForConversation({ organizationId, conversationId });
  assert.equal((await run()).skipped, "ai-off-for-channel");

  await say("what dose of paracetamol for my child?");
  assert.equal((await run()).handedOff, true);
  assert.equal(await sent(), 0);
  const { mode } = await prisma.conversation.findUnique({ where: { id: conversationId } });
  assert.equal(mode, "human");
});

test("two switches flipped together both stick; unknown ones are refused", async () => {
  const { organizationId } = await chat("race");
  await Promise.all([
    updateChannelSwitches({ organizationId, channel: "instagram", data: { ai: false } }),
    updateChannelSwitches({ organizationId, channel: "instagram", data: { comments: false } }),
    dismissOnboarding({ organizationId, dismissed: true }),
  ]);
  assert.deepEqual(await getChannelSwitches({ organizationId, channel: "instagram" }), {
    ai: false,
    automations: true,
    comments: false,
  });
  assert.equal((await getOnboarding({ organizationId })).dismissed, true);
  for (const data of [{ comments: true }, { ai: "yes" }, {}]) {
    await assert.rejects(updateChannelSwitches({ organizationId, channel: "whatsapp", data }));
  }
  await assert.rejects(updateChannelSwitches({ organizationId, channel: "telegram", data: { ai: true } }));
});

test("a rule runs only on its own channel, and not while rules are switched off", async () => {
  const { organizationId, conversationId, contactId, sent } = await chat("rules", { text: "Price?" });
  const rule = (name, channel) =>
    createAutomation({
      organizationId,
      name,
      channel,
      trigger: "MESSAGE_RECEIVED",
      conditions: [{ type: "contains_any", value: "price, cost" }],
      actions: [{ type: "send_message", text: name }],
      isActive: true,
    });
  await rule("everywhere", null);
  await rule("whatsapp only", "whatsapp");
  const instagram = await rule("instagram only", "instagram");
  assert.equal(instagram.channel, "instagram");
  await assert.rejects(rule("bad", "telegram"), /channel must be/);

  const event = { type: "MESSAGE_RECEIVED", text: "Price?", conversationId, contactId };
  await updateChannelSwitches({ organizationId, channel: "whatsapp", data: { automations: false } });
  await runAutomationsForEvent({ organizationId, event });
  assert.equal(await sent(), 0);

  await updateChannelSwitches({ organizationId, channel: "whatsapp", data: { automations: true } });
  await runAutomationsForEvent({ organizationId, event });
  const texts = await prisma.message.findMany({
    where: { organizationId, direction: "outbound" },
    select: { text: true },
  });
  assert.deepEqual(texts.map((row) => row.text).sort(), ["everywhere", "whatsapp only"]);

  // An edit that does not mention the channel leaves it alone.
  const renamed = await updateAutomation({
    organizationId,
    automationId: instagram.id,
    data: { name: "renamed" },
  });
  assert.equal(renamed.channel, "instagram");
});

test("testing a rule checks its conditions and sends nothing", async () => {
  const { organizationId, conversationId, sent } = await chat("dry", { text: "this is nice" });
  const { id: automationId } = await createAutomation({
    organizationId,
    name: "hi",
    trigger: "MESSAGE_RECEIVED",
    conditions: [{ type: "contains_any", value: "hi, hello" }],
    actions: [{ type: "send_message", text: "Welcome to {{organization}}" }],
  });
  const miss = await testAutomation({ organizationId, automationId, conversationId });
  assert.equal(miss.matched, false, "'hi' must not match inside 'this'");
  const hit = await testAutomation({ organizationId, automationId, text: "Hi!" });
  assert.equal(hit.matched, true);
  assert.equal(hit.actions[0].detail, "Welcome to Channels");
  assert.equal(await sent(), 0);
  assert.equal(await prisma.automationRun.count({ where: { organizationId } }), 0);
});

test("without an AI key a real customer never gets the stand-in reply", async (t) => {
  const { organizationId, conversationId, sent } = await chat("nokey", { providerMode: "meta" });
  env.isProduction = true;
  t.after(() => (env.isProduction = false));
  const result = await runAgentForConversation({ organizationId, conversationId });
  assert.equal(result.skipped, "ai-not-configured");
  assert.equal(await sent(), 0);
});

test("choosing managed at sign-up only joins the waiting list", async () => {
  const email = `${slug}@example.test`;
  emails.push(email);
  const session = await registerOrganization({
    organizationName: slug,
    name: "New",
    email,
    password: "a-long-test-password",
    wantsManaged: true,
  });
  assert.equal(session.organization.accountType, "byok");
  const onboarding = await getOnboarding({ organizationId: session.organization.id });
  assert.ok(onboarding.managedRequestedAt);
  assert.equal(onboarding.complete, false);
  assert.ok(onboarding.steps.every((step) => step.done === false));
});

test("asking for our AI is only a request, at sign-up and later", async (t) => {
  const before = { ...env.ai };
  Object.assign(env.ai, { apiKey: "platform-ai", provider: "openai" });
  t.after(() => Object.assign(env.ai, before));
  const signUp = async (label, wantsAi) => {
    const email = `${slug}-${label}@example.test`;
    emails.push(email);
    const session = await registerOrganization({
      organizationName: `${slug} ${label}`,
      name: "New",
      email,
      password: "a-long-test-password",
      wantsAi,
    });
    return session.organization.id;
  };
  const check = async (organizationId, waiting) => {
    const state = await getOnboarding({ organizationId });
    assert.deepEqual([state.accountType, state.aiWaiting, state.managedRequestedAt], ["byok", waiting, null]);
    assert.equal(state.steps.find(({ id }) => id === "ai").done, false);
    return state;
  };
  await check(await signUp("wish", true), true);

  const later = await signUp("later", false);
  await check(later, false);
  await requestIncludedAi({ organizationId: later });
  const { aiRequestedAt } = await check(later, true);
  await requestIncludedAi({ organizationId: later });
  assert.equal((await check(later, true)).aiRequestedAt, aiRequestedAt);

  await prisma.organization.update({ where: { id: later }, data: { accountType: "ai_included" } });
  const granted = await getOnboarding({ organizationId: later });
  assert.equal(granted.aiWaiting, false);
  assert.equal(granted.steps.find(({ id }) => id === "ai").done, true);
});

test("an AI key that failed its test does not count as set up", async () => {
  const email = `${slug}-key@example.test`;
  emails.push(email);
  const session = await registerOrganization({
    organizationName: `${slug} key`,
    name: "Owner",
    email,
    password: "a-long-test-password",
  });
  const organizationId = session.organization.id;
  const aiDone = async () => (await getOnboarding({ organizationId })).steps.find(({ id }) => id === "ai").done;
  await updateCredentialSettings({ organizationId, data: { ai: { provider: "openai", apiKey: "key" } } });
  assert.equal(await aiDone(), true);
  await recordAiTest({ organizationId, ok: false });
  assert.equal(await aiDone(), false);
  await recordAiTest({ organizationId, ok: true });
  assert.equal(await aiDone(), true);
});
