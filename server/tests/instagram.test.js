import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

// Read on import, so set before loading the app.
process.env.INSTAGRAM_APP_ID = "ig-app";
process.env.INSTAGRAM_APP_SECRET = "ig-secret";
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

function mockMeta(t) {
  t.mock.method(globalThis, "fetch", async (url) => {
    const address = String(url);
    if (address.includes("/oauth/access_token")) {
      return Response.json({ data: [{ access_token: "short", user_id: "1" }] });
    }
    if (address.includes("/me?")) {
      return Response.json({ data: [{ user_id: igUserId, username: "shop" }] });
    }
    if (address.includes("subscribed_apps")) return Response.json({ success: true });
    return Response.json({ access_token: "long-token", expires_in: 5_184_000 });
  });
}

test("an account connects only for whoever started, and to one organization", async (t) => {
  mockMeta(t);
  const first = await organization("a");
  const second = await organization("b");
  const who = { organizationId: first.id, userId: "u1" };
  const stateFor = (actor) => new URL(ig.startConnection(actor)).searchParams.get("state");
  const state = stateFor(who);

  const finish = (actor, value) => ig.completeConnection({ ...actor, code: "c#_", state: value });
  await assert.rejects(finish({ organizationId: second.id, userId: "u1" }, state), /expired/);
  await assert.rejects(finish(who, `${state}x`), /expired/);
  await assert.rejects(finish(who, createToken({ ...who, role: "OWNER" })), /expired/);
  assert.throws(() => verifyToken(state));

  assert.deepEqual(await finish(who, state), { username: "shop", subscribed: true, comments: true });

  const [listed] = await ig.listAccounts(who);
  assert.equal(listed.username, "shop");
  assert.equal(listed.accessToken, undefined);
  const stored = await prisma.instagramAccount.findUnique({ where: { igUserId } });
  assert.ok(!stored.accessToken.includes("long-token"));
  const job = await prisma.job.findFirst({ where: { organizationId: first.id } });
  assert.ok(job.runAt > new Date() && job.runAt < stored.tokenExpiresAt);

  await ig.refreshAccountToken({ organizationId: first.id, accountId: stored.id });

  const other = { organizationId: second.id, userId: "u2" };
  await assert.rejects(finish(other, stateFor(other)), /another organization/);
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
