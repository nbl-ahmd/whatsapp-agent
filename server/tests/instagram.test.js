import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

// Read on import, so set before loading the app.
process.env.INSTAGRAM_APP_ID = "ig-app";
process.env.INSTAGRAM_APP_SECRET = "ig-secret";
process.env.INSTAGRAM_CONFIG_ID = "config-1";
const { prisma } = await import("../src/db/prisma.js");
const { createApp } = await import("../src/app.js");
const ig = await import("../src/services/instagram/accounts.js");
const { createToken, verifyToken } = await import("../src/lib/tokens.js");
const { sendToConversation } = await import("../src/services/messages/outbound.js");
const webhook = await import("../src/services/instagram/webhook.js");
const { encryptSecret } = await import("../src/lib/crypto.js");
const { schedulePost, publishPost, cancelPost } = await import("../src/services/instagram/posts.js");
const { getReport } = await import("../src/services/instagram/report.js");
const { processInboundEvent } = await import("../src/services/workers/index.js");
const { validateWorkflow } = await import("../src/services/automation/schema.js");

const slug = `ig-${Math.random().toString(36).slice(2, 8)}`;
const igUserId = `17841${Date.now()}`;

after(async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: slug } } });
  await prisma.$disconnect();
});

const organization = (suffix, accountType = "managed") =>
  prisma.organization.create({ data: { name: "IG", slug: `${slug}-${suffix}`, accountType } });

const sign = (body, secret = "ig-secret") =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

/** Deliver a payload signed the way Meta signs it. */
const handleInstagramWebhook = ({ payload, secret }) => {
  const rawBody = JSON.stringify(payload);
  return webhook.handleInstagramWebhook({ payload, rawBody, signature: sign(rawBody, secret) });
};

function mockMeta(t, accounts) {
  t.mock.method(globalThis, "fetch", async (url) => {
    const address = String(url);
    if (address.includes("/oauth/access_token")) {
      // A system-user token: no expiry.
      return Response.json({ access_token: "system-token", token_type: "bearer" });
    }
    if (address.includes("assigned_instagram_accounts")) return Response.json({ data: accounts });
    return Response.json({ success: true });
  });
}

const stateFor = async (actor) =>
  new URL(await ig.startConnection(actor)).searchParams.get("state");
const finish = (actor, state) => ig.completeConnection({ ...actor, code: "c#_", state });

test("accounts connect only for whoever started, and to one organization", async (t) => {
  const shared = [{ id: igUserId, username: "shop" }];
  mockMeta(t, shared);
  const first = await organization("a");
  const second = await organization("b");
  const who = { organizationId: first.id, userId: "u1" };
  const state = await stateFor(who);

  await assert.rejects(finish({ organizationId: second.id, userId: "u1" }, state), /expired/);
  await assert.rejects(finish(who, `${state}x`), /expired/);
  await assert.rejects(finish(who, createToken({ ...who, role: "OWNER" })), /expired/);
  assert.throws(() => verifyToken(state));

  // A row left by the old login is updated in place.
  await prisma.instagramAccount.create({
    data: {
      organizationId: first.id,
      igUserId,
      username: "old",
      accessToken: "x",
      tokenExpiresAt: new Date(),
      status: "reconnect_required",
    },
  });
  assert.deepEqual(await finish(who, state), {
    accounts: [{ username: "shop", subscribed: true, comments: true }],
  });

  const listed = await ig.listAccounts(who);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].status, "connected");
  assert.equal(listed[0].accessToken, undefined);
  const stored = await prisma.instagramAccount.findUnique({ where: { igUserId } });
  assert.ok(!stored.accessToken.includes("system-token"));
  assert.equal(stored.tokenExpiresAt, null);

  // Another organization sharing this account among others gets nothing.
  shared.unshift({ id: `${igUserId}2`, username: "extra" });
  const other = { organizationId: second.id, userId: "u2" };
  await assert.rejects(finish(other, await stateFor(other)), /another organization/);
  assert.equal(await prisma.instagramAccount.count({ where: { organizationId: second.id } }), 0);

  shared.length = 0;
  await assert.rejects(finish(other, await stateFor(other)), /No Instagram account/);
});

async function connected(suffix, igId) {
  const org = await organization(suffix);
  await prisma.instagramAccount.create({
    data: {
      organizationId: org.id,
      igUserId: igId,
      username: suffix,
      accessToken: encryptSecret("account-token"),
    },
  });
  return org;
}

const dm = (igId, message, sender = "555") => ({
  id: igId,
  time: 1,
  messaging: [{ sender: { id: sender }, recipient: { id: igId }, timestamp: Date.now(), message }],
});

test("signed DMs reach each owner once; echoes are ignored", async (t) => {
  const [firstId, secondId] = [`${igUserId}7`, `${igUserId}8`];
  const first = await connected("d", firstId);
  const second = await connected("e", secondId);
  const server = createApp().listen(0);
  t.after(() => server.close());
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, options) =>
    String(url).startsWith("http://127.0.0.1")
      ? realFetch(url, options)
      : Promise.resolve(Response.json({ name: "Asha" })),
  );
  const body = JSON.stringify({
    object: "instagram",
    entry: [
      dm(firstId, { mid: `${slug}-1`, text: "hello" }),
      dm(firstId, { mid: `${slug}-echo`, text: "mine", is_echo: true }, firstId),
      dm(secondId, { mid: `${slug}-2`, text: "hi" }, "777"),
    ],
  });
  const post = (signature) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/instagram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": signature },
      body,
    });

  assert.equal((await post("sha256=00")).status, 401);
  const signature = sign(body);
  assert.equal((await post(signature)).status, 200);
  assert.equal((await post(signature)).status, 200);

  for (const [org, text] of [
    [first, "hello"],
    [second, "hi"],
  ]) {
    const where = { organizationId: org.id };
    const messages = await prisma.message.findMany({ where });
    assert.deepEqual(
      messages.map((m) => [m.channel, m.text, m.phoneNumberId]),
      [["instagram", text, null]],
    );
    const contact = await prisma.contact.findFirst({ where });
    assert.equal(contact.waId, null);
    assert.equal(contact.name, "Asha");
    // One message job and one "conversation started" job, despite redelivery.
    assert.equal(await prisma.job.count({ where }), 2);
  }
  const [listed] = await ig.listAccounts({ organizationId: first.id });
  assert.ok(listed.lastEventAt);
});

test("shared posts, files and other businesses' buttons are stored, not failed", async (t) => {
  const id = `${igUserId}93`;
  const org = await connected("att", id);
  t.mock.method(globalThis, "fetch", async () => Response.json({ name: "Asha" }));
  const send = (mid, attachment, sender) =>
    dm(id, { mid: `${slug}-${mid}`, attachments: [attachment] }, sender);
  const buttons = { type: "template", payload: { generic: { elements: [{ title: "Click below" }] } } };
  const entry = [
    send("share", { type: "share", payload: { url: "https://example.test/p" } }),
    send("file", { type: "file", payload: { url: "https://example.test/f" } }),
    send("buttons", buttons, "999"),
  ];
  await handleInstagramWebhook({ payload: { entry } });

  const where = { organizationId: org.id };
  const messages = await prisma.message.findMany({ where, orderBy: { createdAt: "asc" } });
  assert.deepEqual(
    messages.map((m) => [m.type, m.text]),
    [
      ["unknown", null],
      ["document", null],
      ["template", "Click below"],
    ],
  );
  assert.equal(await prisma.webhookEvent.count({ where: { ...where, status: "failed" } }), 0);
  // Nothing answers another business's bot.
  const jobs = await prisma.job.findMany({ where });
  assert.ok(jobs.length > 0);
  assert.ok(jobs.every((job) => job.payload.conversationId !== messages[2].conversationId));
});

test("replies go to Instagram once, and only inside 24 hours", async (t) => {
  const id = `${igUserId}6`;
  const org = await connected("f", id);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url: String(url), options });
    return Response.json({ recipient_id: "555", message_id: `${slug}-sent-${calls.length}-${Math.random()}` });
  });
  await handleInstagramWebhook({ payload: { entry: [dm(id, { mid: `${slug}-3`, text: "q" })] } });
  const conversation = await prisma.conversation.findFirst({ where: { organizationId: org.id } });
  const contact = await prisma.contact.findFirst({ where: { organizationId: org.id } });
  const send = () =>
    sendToConversation({
      organizationId: org.id,
      conversation,
      contact,
      text: "answer",
      idempotencyKey: "reply-1",
    });
  calls.length = 0;

  const { message } = await send();
  await send();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://graph.facebook.com/v27.0/${id}/messages`);
  assert.equal(calls[0].options.headers.authorization, "Bearer account-token");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    recipient: { id: "555" },
    message: { text: "answer" },
  });
  assert.deepEqual([message.status, message.channel], ["sent", "instagram"]);

  // A long generated reply is split; one typed by a person is refused.
  calls.length = 0;
  const long = "മരുന്ന് ".repeat(100);
  const reply = (extra) =>
    sendToConversation({ organizationId: org.id, conversation, contact, text: long, ...extra });
  await assert.rejects(reply({ typedByPerson: true }), /1000/);
  await reply({ idempotencyKey: "long-1" });
  await reply({ idempotencyKey: "long-1" });
  const sent = calls.map((c) => JSON.parse(c.options.body).message.text);
  assert.ok(sent.length > 1 && sent.every((part) => Buffer.byteLength(part) <= 1000));
  assert.equal(sent.join(" "), long.trim());

  await prisma.message.updateMany({
    where: { organizationId: org.id, direction: "inbound" },
    data: { timestamp: new Date(Date.now() - 25 * 60 * 60_000) },
  });
  await assert.rejects(
    sendToConversation({ organizationId: org.id, conversation, contact, text: "late" }),
    /24 hours/,
  );
});

test("a matching comment gets one private reply and becomes a conversation", async (t) => {
  const id = `${igUserId}5`;
  const org = await connected("g", id);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    return Response.json({ recipient_id: "888", message_id: `${slug}-private` });
  });
  const rule = (text) => ({
    organizationId: org.id,
    name: text,
    trigger: "COMMENT_RECEIVED",
    // What the Comment to DM tab saves.
    channel: "instagram",
    conditions: [{ type: "contains_any", value: "cost, price" }],
    actions: [{ type: "send_message", text }],
    isActive: true,
  });
  // Two rules match; Meta still allows only one reply per comment.
  await prisma.automation.create({ data: rule("Hi {{contact.name}}, see our price list") });
  await prisma.automation.create({ data: rule("second") });

  const comment = (commentId, text, from) => ({
    id,
    changes: [
      { field: "comments", value: { comment_id: commentId, text, from, media: { id: "m1" } } },
    ],
  });
  const entry = [
    comment(`${slug}-c1`, "PRICE please", { id: "888", username: "asha" }),
    comment(`${slug}-c2`, "nice photo", { id: "889", username: "ben" }),
    comment(`${slug}-c3`, "price is in bio", { id, username: "g" }),
  ];
  await handleInstagramWebhook({ payload: { entry } });
  await handleInstagramWebhook({ payload: { entry } });

  const jobs = await prisma.job.findMany({ where: { organizationId: org.id } });
  assert.equal(jobs.length, 2); // our own comment is ignored, redelivery adds none
  for (const job of jobs) await processInboundEvent(job.payload);
  for (const job of jobs) await processInboundEvent(job.payload);

  assert.deepEqual(calls, [
    {
      url: `https://graph.facebook.com/v27.0/${id}/messages`,
      body: {
        recipient: { comment_id: `${slug}-c1` },
        message: { text: "Hi asha, see our price list" },
      },
    },
  ]);
  const conversation = await prisma.conversation.findFirst({
    where: { organizationId: org.id },
    include: { contact: true, messages: true },
  });
  assert.equal(conversation.contact.instagramId, "888");
  assert.deepEqual(
    conversation.messages.map((m) => [m.direction, m.status]),
    [["outbound", "sent"]],
  );
});

test("a medical comment goes to a person, not to the rule's message", async (t) => {
  const id = `${igUserId}4`;
  const org = await connected("h", id);
  const texts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    texts.push(JSON.parse(options.body).message.text);
    return Response.json({ recipient_id: "890", message_id: `${slug}-medical` });
  });
  await prisma.automation.create({
    data: {
      organizationId: org.id,
      name: "all",
      trigger: "COMMENT_RECEIVED",
      conditions: [],
      actions: [{ type: "send_message", text: "Our price list" }],
      isActive: true,
    },
  });
  const value = {
    comment_id: `${slug}-c4`,
    text: "What dose of paracetamol for a child",
    from: { id: "890", username: "cy" },
  };
  await handleInstagramWebhook({
    payload: { entry: [{ id, changes: [{ field: "comments", value }] }] },
  });
  const [job] = await prisma.job.findMany({ where: { organizationId: org.id } });
  await processInboundEvent(job.payload);

  assert.equal(texts.length, 1);
  assert.match(texts[0], /health questions/);
  const conversation = await prisma.conversation.findFirst({ where: { organizationId: org.id } });
  assert.equal(conversation.mode, "human");
  assert.match(conversation.lastMessagePreview, /^Medical comment: What dose/);
});

test("a comment rule must be one message with text conditions", () => {
  const check = (extra) =>
    validateWorkflow({
      trigger: "COMMENT_RECEIVED",
      conditions: [],
      actions: [{ type: "send_message", text: "hi" }],
      ...extra,
    });
  check();
  assert.throws(() => check({ actions: [{ type: "handoff_human" }] }), /exactly one message/);
  assert.throws(() => check({ conditions: [{ type: "contact_tag", value: "x" }] }), /text/);
});

test("a post is published once, waits for processing, and reports refusals", async (t) => {
  const id = `${igUserId}3`;
  const org = await connected("i", id);
  const account = await prisma.instagramAccount.findFirst({ where: { organizationId: org.id } });
  const calls = [];
  let states = ["IN_PROGRESS", "FINISHED"];
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname.replace("/v27.0/", "");
    calls.push(path);
    if (path === `${id}/media`) return Response.json({ id: "box" });
    if (path === "box") return Response.json({ status_code: states.shift() });
    return Response.json({ id: "post-1" });
  });
  const schedule = (extra) =>
    schedulePost({
      organizationId: org.id,
      data: { accountId: account.id, mediaUrl: "https://example.com/a.jpg", ...extra },
    });
  await assert.rejects(schedule({ mediaUrl: "http://example.com/a.jpg" }), /https/);
  await assert.rejects(schedule({ accountId: "someone-else" }), /connected/);

  const later = new Date(Date.now() + 60 * 60_000);
  const post = await schedule({ publishAt: later.toISOString(), mediaType: "reel" });
  const read = () => prisma.instagramPost.findUnique({ where: { id: post.id } });
  const job = () => ({ organizationId: org.id, postId: post.id });
  await publishPost(job());
  assert.equal((await read()).status, "publishing");
  await publishPost({ ...job(), attempt: 1 });
  await publishPost({ ...job(), attempt: 1 });
  await publishPost(job());
  assert.equal((await read()).status, "published");
  assert.deepEqual(calls, [`${id}/media`, "box", "box", `${id}/media_publish`]);
  await assert.rejects(cancelPost({ organizationId: org.id, postId: post.id }), /no longer/);

  states = ["ERROR"];
  calls.length = 0;
  const bad = await schedule({ publishAt: later.toISOString() });
  await publishPost({ organizationId: org.id, postId: bad.id });
  const failed = await prisma.instagramPost.findUnique({ where: { id: bad.id } });
  assert.equal(failed.status, "failed");
  assert.ok(!calls.includes(`${id}/media_publish`));

  states = ["PUBLISHED"];
  const out = await schedule({ publishAt: later.toISOString() });
  await publishPost({ organizationId: org.id, postId: out.id });
  const done = await prisma.instagramPost.findUnique({ where: { id: out.id } });
  assert.equal(done.status, "published");
  assert.ok(!calls.includes(`${id}/media_publish`));
});

test("the report keeps working when one of Meta's calls is refused", async (t) => {
  const id = `${igUserId}2`;
  const org = await connected("j", id);
  const account = await prisma.instagramAccount.findFirst({ where: { organizationId: org.id } });
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname;
    const metric = new URL(url).searchParams.get("metric");
    if (metric === "reach") {
      return Response.json({ data: [{ name: "reach", total_value: { value: 9 } }] });
    }
    if (path.endsWith("/insights")) {
      return Response.json({ error: { message: "no permission" } }, { status: 400 });
    }
    if (path.endsWith("/media")) return Response.json({ data: [{ id: "m", like_count: 3 }] });
    return Response.json({ followers_count: 7, media_count: 1 });
  });
  const report = await getReport({ organizationId: org.id, accountId: account.id });
  assert.equal(report.followers, 7);
  assert.equal(report.media[0].likes, 3);
  assert.deepEqual(report.insights, { reach: 9 });
  assert.deepEqual(report.errors, ["Instagram: no permission"]);
});

test("each business signs with its own Meta app, and only for its own account", async () => {
  const { updateCredentialSettings, getInstagramConfig } = await import(
    "../src/services/settings/index.js"
  );
  const [mineId, theirsId] = [`${igUserId}91`, `${igUserId}92`];
  const mine = await organization("own-app", "byok");
  const theirs = await organization("other-app", "byok");
  for (const [org, igId, appSecret] of [
    [mine, mineId, "my-secret"],
    [theirs, theirsId, "their-secret"],
  ]) {
    // The platform's app is not offered to a business on its own keys.
    assert.equal((await getInstagramConfig({ organizationId: org.id })).configured, false);
    await updateCredentialSettings({
      organizationId: org.id,
      data: { instagram: { appId: "1", configId: "2", appSecret } },
    });
    assert.equal((await getInstagramConfig({ organizationId: org.id })).source, "settings");
    await prisma.instagramAccount.create({
      data: { organizationId: org.id, igUserId: igId, username: igId, accessToken: encryptSecret("t") },
    });
  }

  const count = (org) => prisma.webhookEvent.count({ where: { organizationId: org.id } });
  const entry = (igId, n) => dm(igId, { mid: `${slug}-own-${igId}-${n}`, text: "hi" });

  // Signed by "mine", but also naming the other business's account.
  const mixed = { entry: [entry(mineId, 1), entry(theirsId, 1)] };
  assert.deepEqual(await handleInstagramWebhook({ payload: mixed, secret: "my-secret" }), { accepted: true });
  assert.equal(await count(mine), 1);
  assert.equal(await count(theirs), 0);

  const forged = { entry: [entry(theirsId, 2)] };
  for (const secret of ["my-secret", "ig-secret"]) {
    assert.deepEqual(await handleInstagramWebhook({ payload: forged, secret }), { accepted: false });
  }
  assert.equal(await count(theirs), 0);
  const [event] = await prisma.webhookEvent.findMany({ where: { organizationId: mine.id } });
  assert.equal(event.eventType, "MESSAGE_RECEIVED");
});
