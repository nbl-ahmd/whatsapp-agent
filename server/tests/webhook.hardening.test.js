import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { hashWebhookPayload } from "../src/services/webhooks/process.js";

const SECRET = "hardening-secret";
const marker = `hardening-${Math.random().toString(36).slice(2, 8)}`;

after(async () => {
  await prisma.webhookEvent.deleteMany({ where: { payload: { path: ["marker"], equals: marker } } });
  await prisma.$disconnect();
});

async function post(body, headers = {}) {
  const server = createApp().listen(0);
  try {
    return await fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/whatsapp`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
  } finally {
    server.close();
  }
}

function withEnv(t, { isProduction, appSecret }) {
  const before = [env.isProduction, env.meta.appSecret];
  env.isProduction = isProduction;
  env.meta.appSecret = appSecret;
  t.after(() => {
    [env.isProduction, env.meta.appSecret] = before;
  });
}

const signed = (body) => ({
  "x-hub-signature-256": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
});

test("production rejects an unsigned payload even with no secret configured", async (t) => {
  withEnv(t, { isProduction: true, appSecret: "" });
  const res = await post(JSON.stringify({ entry: [], marker }));
  assert.equal(res.status, 401);
});

test("a processing failure answers 500 and the redelivery is processed", async (t) => {
  withEnv(t, { isProduction: true, appSecret: SECRET });
  const body = JSON.stringify({ entry: [], marker, n: 1 });

  const create = prisma.webhookEvent.update;
  prisma.webhookEvent.update = async () => {
    throw new Error("database went away");
  };
  t.after(() => {
    prisma.webhookEvent.update = create;
  });
  assert.equal((await post(body, signed(body))).status, 500);

  prisma.webhookEvent.update = create;
  const retry = await post(body, signed(body));
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).duplicate, false);
  const event = await prisma.webhookEvent.findUnique({
    where: { externalEventId: hashWebhookPayload(body) },
  });
  assert.equal(event.status, "ignored");

  const again = await post(body, signed(body));
  assert.equal((await again.json()).duplicate, true);
});
