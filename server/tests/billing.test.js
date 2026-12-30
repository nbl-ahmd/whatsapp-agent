import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";

// A stand-in for the AI company, so that no real key or money is involved.
let asked = 0;
const ai = createServer((req, res) => {
  asked += 1;
  req.resume();
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      choices: [{ message: { content: "We open at nine." } }],
      usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1100 },
    }),
  );
});
await new Promise((done) => ai.listen(0, "127.0.0.1", done));
process.env.AI_PROVIDER = "openai";
process.env.AI_API_KEY = "test-key";
process.env.AI_MODEL = "gemini-3.5-flash-lite";
process.env.AI_BASE_URL = `http://127.0.0.1:${ai.address().port}`;

const { prisma } = await import("../src/db/prisma.js");
const { createApp } = await import("../src/app.js");
const { registerOrganization } = await import("../src/services/auth/service.js");
const { runAgentForConversation } = await import("../src/services/ai/agent.js");
const { changeCredits, chargeAnswer, getCredits } = await import("../src/services/billing/credits.js");
const { estimateCost } = await import("../src/services/billing/prices.js");
const { sendToConversation } = await import("../src/services/messages/outbound.js");
const { getPlanUsage } = await import("../src/services/plans/index.js");
const { deleteOrganizationData } = await import("../src/services/privacy/index.js");

const run = `billing-${Date.now()}`;
const ids = [];
let app;
let url;
let operator;
let owner;

async function signUp(name) {
  const result = await registerOrganization({
    organizationName: `${run} ${name}`,
    name,
    email: `${run}-${name}@example.com`,
    password: "a-long-test-password",
  });
  ids.push(result.organization.id);
  return { id: result.organization.id, token: result.token, userId: result.user.id };
}

const call = async (path, { token, method = "GET", body } = {}) => {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  });
  const json = await response.json();
  return { status: response.status, data: json.data, error: json.error };
};
const admin = (path, options) => call(`/api/operator${path}`, { token: operator.token, ...options });

/** A business with an agent and a practice number; `say` is a customer writing. */
async function chatWith(organizationId, suffix) {
  await prisma.aIAgent.updateMany({ where: { organizationId }, data: { isActive: false } });
  await prisma.aIAgent.create({ data: { organizationId, name: "Front desk", systemPrompt: "Be brief.", isActive: true } });
  const { settings } = await prisma.organization.findUnique({ where: { id: organizationId } });
  await prisma.organization.update({
    where: { id: organizationId },
    data: { settings: { ...settings, channels: { whatsapp: { ai: true, automations: true } } } },
  });
  const account = await prisma.whatsAppAccount.create({ data: { organizationId, name: "a" } });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `${run}-${suffix}`,
      displayPhoneNumber: "+15550000000",
      providerMode: "simulator",
    },
  });
  let count = 0;
  return async (text) => {
    count += 1;
    const contact = await prisma.contact.create({ data: { organizationId, waId: `1555${suffix}${count}` } });
    const conversation = await prisma.conversation.create({
      data: { organizationId, contactId: contact.id, phoneNumberId: number.id },
    });
    const message = await prisma.message.create({
      data: {
        organizationId,
        conversationId: conversation.id,
        contactId: contact.id,
        phoneNumberId: number.id,
        direction: "inbound",
        type: "text",
        text,
        status: "received",
      },
    });
    const answer = () =>
      runAgentForConversation({ organizationId, conversationId: conversation.id, triggerMessageId: message.id });
    return { answer, conversation, contact, message };
  };
}

before(async () => {
  app = createApp().listen(0, "127.0.0.1");
  await new Promise((done) => app.once("listening", done));
  url = `http://127.0.0.1:${app.address().port}`;
  operator = await signUp("operator");
  owner = await signUp("owner");
  await prisma.user.update({ where: { id: operator.userId }, data: { isOperator: true } });
});

after(async () => {
  await prisma.auditLog.deleteMany({ where: { OR: [{ entityId: { in: ids } }, { userId: operator.userId }] } });
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
  app.close();
  ai.close();
});

test("only people who run the service can use the operator routes", async () => {
  const routes = [
    ["GET", "/clients"],
    ["GET", `/clients/${owner.id}`],
    ["PATCH", `/clients/${owner.id}`],
    ["POST", `/clients/${owner.id}/payments`],
    ["DELETE", `/clients/${owner.id}/payments/x`],
    ["POST", `/clients/${owner.id}/credits`],
    ["PATCH", `/clients/${owner.id}/users/${owner.userId}`],
    ["GET", "/payment-requests"],
    ["GET", "/payment-requests/count"],
    ["POST", "/payment-requests/x/approve"],
    ["POST", "/payment-requests/x/reject"],
    ["GET", "/platform"],
    ["PATCH", "/platform"],
    ["PATCH", "/plans/trial"],
    ["POST", "/operators"],
    ["POST", "/test-ai"],
  ];
  for (const [method, path] of routes) {
    const body = method === "GET" ? undefined : { plan: "unlimited", isOperator: true, email: `${run}-owner@example.com` };
    assert.equal((await call(`/api/operator${path}`, { token: owner.token, method, body })).status, 404, `${method} ${path}`);
    assert.equal((await call(`/api/operator${path}`, { method, body })).status, 401, `${method} ${path}`);
  }
  assert.equal((await prisma.user.findUnique({ where: { id: owner.userId } })).isOperator, false);
  const me = await call("/api/auth/me", { token: operator.token });
  assert.equal(me.data.user.isOperator, true);
});

test("a teammate cannot take over the login of someone who runs the service", async () => {
  const { id, token } = await signUp("mixed");
  const setup = await prisma.user.create({
    data: { organizationId: id, email: `${run}-setup@example.com`, passwordHash: "x", role: "ADMIN", isOperator: true },
  });
  const change = await call(`/api/organizations/users/${setup.id}`, {
    token,
    method: "PATCH",
    body: { password: "another-long-password" },
  });
  assert.equal(change.status, 403);
  assert.equal((await prisma.user.findUnique({ where: { id: setup.id } })).passwordHash, "x");
});

test("the whole way: approve, answer, run out, hand over, top up", async () => {
  const client = await signUp("client");
  const say = await chatWith(client.id, "71");

  // Own keys: the operator's key is not used, so nothing is charged.
  const before = asked;
  await (await say("When do you open?")).answer();
  assert.equal(asked, before);
  assert.equal((await getCredits(client.id)).used, 0);

  const approved = await admin(`/clients/${client.id}`, {
    method: "PATCH",
    body: { accountType: "ai_included", limits: { aiCredits: 2 } },
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.accountType, "ai_included");

  const first = await say("When do you open?");
  assert.equal((await first.answer()).replied, true);
  await first.answer();
  assert.equal((await getCredits(client.id)).left, 1, "the same message is charged once");
  await (await say("And on Sunday?")).answer();
  assert.equal((await getCredits(client.id)).left, 0);

  const cost = await prisma.aiUsage.findMany({ where: { organizationId: client.id } });
  assert.equal(cost.length, 2);
  // 1000 in at $0.30 and 100 out (thinking included) at $2.50 a million.
  assert.equal(cost[0].cost, 550);

  const spent = asked;
  const third = await say("Do you have parking?");
  assert.equal((await third.answer()).skipped, "no-credits");
  assert.equal(asked, spent, "nothing is asked of the AI without credits");
  assert.equal((await prisma.conversation.findUnique({ where: { id: third.conversation.id } })).mode, "human");
  assert.equal(await prisma.message.count({ where: { conversationId: third.conversation.id, direction: "outbound" } }), 0);

  const medical = await say("What dose of ibuprofen can I take?");
  assert.equal((await medical.answer()).replied, true, "medical questions still go to a person");

  const paid = await admin(`/clients/${client.id}/payments`, {
    method: "POST",
    body: { kind: "credits", amount: 50000, method: "upi", credits: 3, requestId: `${run}-topup` },
  });
  assert.equal(paid.status, 200);
  await admin(`/clients/${client.id}/payments`, {
    method: "POST",
    body: { kind: "credits", amount: 50000, method: "upi", credits: 3, requestId: `${run}-topup` },
  });
  assert.equal((await getCredits(client.id)).left, 3, "pressing twice adds credits once");
  assert.equal((await (await say("Do you have parking?")).answer()).replied, true);
  const now = await getCredits(client.id);
  assert.deepEqual([now.extra, now.left], [2, 2]);
});

test("bought credits work even when the plan's messages are used up", async () => {
  const { id } = await signUp("bought");
  const say = await chatWith(id, "73");
  await admin(`/clients/${id}`, {
    method: "PATCH",
    body: { accountType: "ai_included", limits: { aiCredits: 1, monthlyMessages: 1 } },
  });
  await admin(`/clients/${id}/credits`, { method: "POST", body: { amount: 3 } });
  for (const text of ["Hello", "Where are you?", "Do you deliver?"]) {
    assert.equal((await (await say(text)).answer()).replied, true);
  }
  assert.equal((await getCredits(id)).extra, 1);
  const chat = await say("Hi");
  await assert.rejects(
    sendToConversation({ organizationId: id, conversation: chat.conversation, contact: chat.contact, text: "A rule" }),
    /limit for messages/,
  );
});

test("someone who runs the service can add another, and the AI and payment details can be set", async () => {
  const email = `${run}-owner@example.com`;
  const added = await admin("/operators", { method: "POST", body: { email, isOperator: true } });
  assert.ok(added.data.operators.some((person) => person.email === email));
  assert.equal((await call("/api/operator/clients", { token: owner.token })).status, 200);
  await admin("/operators", { method: "POST", body: { email, isOperator: false } });
  assert.equal((await call("/api/operator/clients", { token: owner.token })).status, 404);
  const self = { email: `${run}-operator@example.com`, isOperator: false };
  assert.equal((await admin("/operators", { method: "POST", body: self })).status, 400);
  assert.equal((await admin("/test-ai", { method: "POST" })).data.text, "We open at nine.");
});

test("answers at the same moment never take extra credits twice or below zero", async () => {
  const { id: organizationId } = await signUp("race");
  await admin(`/clients/${organizationId}`, { method: "PATCH", body: { limits: { aiCredits: 0 } } });
  await changeCredits({ organizationId, amount: 3, kind: "correction" });
  await Promise.all(
    Array.from({ length: 6 }, (_, index) =>
      chargeAnswer({ organizationId, config: { modelFixed: true }, key: `${run}-race-${index % 5}` }),
    ),
  );
  const { extra, used } = await getCredits(organizationId);
  assert.equal(used, 5);
  assert.equal(extra, 0);
  assert.equal(await changeCredits({ organizationId, amount: -10, kind: "correction" }), 0);
});

test("a plan payment sets the plan and date, and removing it puts both back", async () => {
  const { id } = await signUp("payer");
  const body = { kind: "plan", amount: 199900, method: "bank", plan: "starter", paidUntil: "2099-01-31", reference: "UTR 1" };
  const { data } = await admin(`/clients/${id}/payments`, { method: "POST", body });
  assert.equal(data.plan, "starter");
  assert.equal(data.payment, "paid");
  assert.equal(data.payments[0].recordedBy, `${run}-operator@example.com`);
  const removed = await admin(`/clients/${id}/payments/${data.payments[0].id}`, { method: "DELETE" });
  assert.equal(removed.data.plan, "trial");
  assert.equal(removed.data.paidUntil, null);
  assert.equal((await admin(`/clients/${id}/payments/${data.payments[0].id}`, { method: "DELETE" })).status, 409);

  for (const bad of [{ ...body, amount: undefined }, { ...body, amount: -1 }, { ...body, paidUntil: "" }, { ...body, plan: "gold" }]) {
    assert.equal((await admin(`/clients/${id}/payments`, { method: "POST", body: bad })).status, 400);
  }
});

test("a business reports a payment, and nothing changes until it is approved", async () => {
  const saved = { plan: await prisma.plan.findUnique({ where: { name: "growth" } }), platform: await prisma.platformSetting.findUnique({ where: { id: 1 } }) };
  try {
    await admin("/plans/growth", { method: "PATCH", body: { price: 500000 } });
    await admin("/platform", { method: "PATCH", body: { creditPrice: 50 } });
    const { id, token } = await signUp("reporter");
    const other = await signUp("stranger");
    await admin(`/clients/${id}`, { method: "PATCH", body: { accountType: "ai_included" } });
    let count = 0;
    const report = (body, who = token) =>
      call("/api/organizations/billing/requests", {
        token: who,
        method: "POST",
        body: { method: "upi", reference: `R${run}${count}`, requestId: `${run}-r${(count += 1)}`, ...body },
      });
    const waiting = async () => (await admin("/payment-requests")).data.waiting.filter((entry) => entry.organizationId === id);

    // The price comes from us, whatever the browser says.
    const plan = await report({ kind: "plan", plan: "growth", months: 2, amount: 1, credits: 999999 });
    assert.equal(plan.status, 200);
    assert.equal(plan.data.requests[0].amount, 1000000);
    const twice = { kind: "credits", amount: 25030, credits: 999999, requestId: `${run}-same`, reference: `utr ${run}-7` };
    assert.equal((await report(twice)).status, 200);
    assert.equal((await report(twice)).data.requests.length, 2, "pressing twice sends one");
    assert.equal((await report(twice, other.token)).status, 400, "own keys buy no credits");
    assert.equal(plan.data.plan, "trial");
    assert.equal((await getCredits(id)).extra, 0);
    for (const bad of [{ kind: "plan", plan: "unlimited" }, { kind: "plan", plan: "growth", months: 0 }, { kind: "credits", amount: 49 }, { kind: "credits", amount: 100, reference: "" }, { kind: "gift" }]) {
      assert.equal((await report(bad)).status, 400, JSON.stringify(bad));
    }

    const [planRequest, creditRequest] = await waiting();
    assert.equal(creditRequest.credits, 500);
    assert.equal((await admin("/clients")).data.clients.find((client) => client.id === id).toCheck, 2);

    // A price change later does not change what they already paid for.
    await admin("/platform", { method: "PATCH", body: { creditPrice: 100 } });
    const approve = (request, body = {}) => admin(`/payment-requests/${request.id}/approve`, { method: "POST", body });
    const both = await Promise.all([approve(creditRequest), approve(creditRequest)]);
    assert.deepEqual(both.map((result) => result.status).sort(), [200, 409]);
    assert.equal((await getCredits(id)).extra, 500, "approving twice adds credits once");

    assert.equal((await approve(planRequest)).status, 400, "a plan needs an end date");
    assert.equal((await waiting()).length, 1, "a failed approval still waits");
    assert.equal((await approve(planRequest, { paidUntil: "2099-03-01" })).status, 200);
    const now = await call("/api/organizations/billing", { token });
    assert.equal(now.data.plan, "growth");
    assert.equal(now.data.payments.length, 2);
    assert.equal(now.data.requests.length, 0);

    // The same reference again is marked; less money arrived, so fewer credits.
    await report({ kind: "credits", amount: 20000, reference: `UTR-${run} 7` });
    const [again] = await waiting();
    assert.equal(again.seenBefore, true);
    const stranger = await call(`/api/organizations/billing/requests/${again.id}`, { token: other.token, method: "DELETE" });
    assert.equal(stranger.status, 404);
    await approve(again, { amount: 10000 });
    assert.equal((await getCredits(id)).extra, 600);

    await report({ kind: "credits", amount: 10000 });
    const [refused] = await waiting();
    assert.equal(refused.seenBefore, false);
    assert.equal((await admin(`/payment-requests/${refused.id}/reject`, { method: "POST", body: {} })).status, 400);
    assert.equal((await admin(`/payment-requests/${refused.id}/reject`, { method: "POST", body: { reason: "No money arrived" } })).status, 200);
    assert.equal((await call(`/api/organizations/billing/requests/${refused.id}`, { token, method: "DELETE" })).status, 409);
    const told = (await call("/api/organizations/billing", { token })).data;
    assert.equal(told.requests[0].reason, "No money arrived");
    assert.ok(!JSON.stringify(told).includes(`${run}-operator@`), "who decided is not shown");

    for (let index = 0; index < 5; index += 1) assert.equal((await report({ kind: "credits", amount: 10000 })).status, 200);
    assert.equal((await report({ kind: "credits", amount: 10000 })).status, 409, "no more than five wait");

    // Money written down by us: rupees in, credits worked out.
    const direct = await admin(`/clients/${id}/payments`, { method: "POST", body: { kind: "credits", amount: 50000, method: "cash" } });
    assert.equal(direct.data.payments[0].credits, 500);
    assert.equal((await admin("/platform", { method: "PATCH", body: { creditPrice: 0 } })).status, 400);
  } finally {
    await prisma.plan.deleteMany({ where: { name: "growth" } });
    if (saved.plan) await prisma.plan.create({ data: saved.plan });
    await prisma.platformSetting.deleteMany();
    if (saved.platform) await prisma.platformSetting.create({ data: saved.platform });
  }
});

test("paid time and agreed prices stay with the plan they were for", async () => {
  const saved = await prisma.plan.findMany();
  const platform = await prisma.platformSetting.findUnique({ where: { id: 1 } });
  try {
    await admin("/plans/starter", { method: "PATCH", body: { price: 199900 } });
    await admin("/plans/growth", { method: "PATCH", body: { price: 499900 } });
    await admin("/platform", { method: "PATCH", body: { creditPrice: 50 } });
    const { id, token } = await signUp("mover");
    const own = async () => (await call("/api/organizations/billing", { token })).data;
    const setup = (body) => admin(`/clients/${id}`, { method: "PATCH", body });
    const price = (data, plan) => data.pay.plans.find(({ name }) => name === plan)?.price;

    await setup({ accountType: "ai_included", price: 99900 });
    assert.equal(price(await own(), "trial"), undefined, "the trial is never sold");
    await setup({ plan: "starter" });
    assert.equal(price(await own(), "starter"), 99900);
    assert.equal(price(await own(), "growth"), 499900);

    // Two payments that wait at once: the second must see the date the first one set.
    for (const index of [1, 2]) {
      const body = { kind: "plan", plan: "starter", months: 1, method: "upi", reference: `M${run}${index}`, requestId: `${run}-m${index}` };
      assert.equal((await call("/api/organizations/billing/requests", { token, method: "POST", body })).status, 200);
    }
    const [first, second] = (await admin("/payment-requests")).data.waiting.filter((entry) => entry.organizationId === id);
    const approve = (request, body) => admin(`/payment-requests/${request.id}/approve`, { method: "POST", body });
    const fromOldPage = { paidUntil: "2099-01-30", currentPaidUntil: null };
    const both = await Promise.all([approve(first, fromOldPage), approve(second, fromOldPage)]);
    assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409], "an old date is never used twice");
    const left = (await admin("/payment-requests")).data.waiting.find((entry) => entry.organizationId === id);
    assert.equal(left.paidUntil, "2099-01-30T23:59:59.000Z");
    assert.equal((await approve(left, { paidUntil: "2099-02-28", currentPaidUntil: left.paidUntil })).status, 200);

    // Moving up ends the old agreed price, and removing the payment brings it back.
    const up = { kind: "plan", plan: "growth", amount: 499900, method: "upi", paidUntil: "2099-03-01" };
    const { data } = await admin(`/clients/${id}/payments`, { method: "POST", body: up });
    assert.equal(data.price, null);
    assert.equal(price(await own(), "growth"), 499900);
    const payment = data.payments.find((entry) => entry.plan === "growth");
    const undone = await admin(`/clients/${id}/payments/${payment.id}`, { method: "DELETE" });
    assert.deepEqual([undone.data.plan, undone.data.price], ["starter", 99900]);

    assert.equal((await own()).pay.creditPrice, 50);
    await setup({ limits: { aiCredits: null } });
    assert.equal((await own()).pay.creditPrice, null, "nothing to buy without a limit");
  } finally {
    await prisma.plan.deleteMany();
    await prisma.plan.createMany({ data: saved });
    await prisma.platformSetting.deleteMany();
    if (platform) await prisma.platformSetting.create({ data: platform });
  }
});

test("limits, switches and pause take effect, and a person can always reply", async () => {
  const { id } = await signUp("limits");
  const say = await chatWith(id, "72");
  await admin(`/clients/${id}`, { method: "PATCH", body: { accountType: "ai_included", limits: { automations: 9, monthlyMessages: null } } });
  const usage = await getPlanUsage(id);
  assert.equal(usage.items.find((item) => item.key === "automations").limit, 9);
  assert.equal(usage.items.find((item) => item.key === "monthlyMessages").limit, null);

  await admin(`/clients/${id}`, { method: "PATCH", body: { disabled: ["ai"] } });
  const spent = asked;
  const chat = await say("Hello");
  assert.equal((await chat.answer()).skipped, "switched-off-by-operator");
  assert.equal(asked, spent);

  await admin(`/clients/${id}`, { method: "PATCH", body: { disabled: [], paused: true } });
  const send = (extra) => sendToConversation({ organizationId: id, ...chat, message: undefined, text: "hi", ...extra });
  await assert.rejects(send(), /paused/);
  assert.equal((await send({ typedByPerson: true })).message.status, "sent");
  await admin(`/clients/${id}`, { method: "PATCH", body: { paused: false } });
  assert.equal((await (await say("Hello")).answer()).replied, true);
  assert.equal((await admin(`/clients/${id}`, { method: "PATCH", body: { limits: { everything: 1 } } })).status, 400);
});

test("a business sees its own plan, but not our notes or costs", async () => {
  await admin(`/clients/${owner.id}`, { method: "PATCH", body: { note: "private words", accountType: "ai_included" } });
  const own = await call("/api/organizations/billing", { token: owner.token });
  assert.equal(own.status, 200);
  assert.equal(own.data.credits.left, 500);
  const seen = JSON.stringify([
    own.data,
    (await call("/api/organizations", { token: owner.token })).data,
    (await call("/api/logs/audit", { token: owner.token })).data,
  ]);
  assert.ok(!seen.includes("private words"));
  assert.ok(!seen.includes("operator."));
  assert.ok(!/"cost"/.test(seen));
});

test("a blocked login stops working at once", async () => {
  const { id, token, userId } = await signUp("blocked");
  await admin(`/clients/${id}/users/${userId}`, { method: "PATCH", body: { isActive: false } });
  assert.equal((await call("/api/auth/me", { token })).status, 401);
});

test("client lists and details never hold keys", async () => {
  const list = await admin("/clients");
  assert.ok(list.data.clients.some((client) => client.id === owner.id));
  const detail = await admin(`/clients/${owner.id}`);
  assert.equal(detail.data.ready.length, 7);
  assert.ok(!/test-key|passwordHash|Encrypted/.test(JSON.stringify([list.data, detail.data])));
});

test("an unknown model has an unknown cost, and speech costs more from 2027", () => {
  assert.equal(estimateCost({ model: "other", inputTokens: 1, outputTokens: 1 }), null);
  const speech = { model: "gemini-3.8-flash-lite-tts", inputTokens: 0, outputTokens: 1000 };
  assert.equal(estimateCost({ ...speech, at: Date.UTC(2026, 11, 31) }), 6000);
  assert.equal(estimateCost({ ...speech, at: Date.UTC(2027, 0, 1) }), 12000);
});

test("deleting a business deletes its billing too", async () => {
  const { id } = await signUp("leaving");
  await admin(`/clients/${id}/credits`, { method: "POST", body: { amount: 5, note: "gift" } });
  await deleteOrganizationData({ organizationId: id });
  assert.equal(await prisma.creditEntry.count({ where: { organizationId: id } }), 0);
  assert.equal(await prisma.auditLog.count({ where: { entityId: id } }), 0);
});
