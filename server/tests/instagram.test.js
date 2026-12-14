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

const slug = `ig-${Math.random().toString(36).slice(2, 8)}`;
const igUserId = `17841${Date.now()}`;

after(async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: slug } } });
  await prisma.$disconnect();
});

const organization = (suffix) =>
  prisma.organization.create({ data: { name: "IG", slug: `${slug}-${suffix}` } });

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

const stateFor = (actor) => new URL(ig.startConnection(actor)).searchParams.get("state");
const finish = (actor, state) => ig.completeConnection({ ...actor, code: "c#_", state });

test("accounts connect only for whoever started, and to one organization", async (t) => {
  const shared = [{ id: igUserId, username: "shop" }];
  mockMeta(t, shared);
  const first = await organization("a");
  const second = await organization("b");
  const who = { organizationId: first.id, userId: "u1" };
  const state = stateFor(who);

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
  await assert.rejects(finish(other, stateFor(other)), /another organization/);
  assert.equal(await prisma.instagramAccount.count({ where: { organizationId: second.id } }), 0);

  shared.length = 0;
  await assert.rejects(finish(other, stateFor(other)), /No Instagram account/);
});

test("Instagram webhooks need a valid signature and reach the owning organization", async (t) => {
  const org = await organization("c");
  const id = `${igUserId}9`;
  await prisma.instagramAccount.create({
    data: {
      organizationId: org.id,
      igUserId: id,
      username: "hooks",
      accessToken: "x",
      tokenExpiresAt: new Date(Date.now() + 1000),
    },
  });
  const server = createApp().listen(0);
  t.after(() => server.close());
  const body = JSON.stringify({ object: "instagram", entry: [{ id, time: 1 }] });
  const post = (signature) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/instagram`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": signature },
      body,
    });

  assert.equal((await post("sha256=00")).status, 401);
  const signature = `sha256=${createHmac("sha256", "ig-secret").update(body).digest("hex")}`;
  assert.equal((await post(signature)).status, 200);
  assert.equal((await post(signature)).status, 200);
  const [listed] = await ig.listAccounts({ organizationId: org.id });
  assert.ok(listed.lastEventAt);
  assert.equal(
    await prisma.webhookEvent.count({ where: { organizationId: org.id, source: "instagram" } }),
    1,
  );
});

test("an Instagram conversation is refused cleanly by the send path", async () => {
  assert.throws(
    () => sendToConversation({ conversation: { channel: "instagram" }, contact: {} }),
    /not available yet/,
  );
});
