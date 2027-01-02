import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { createToken } from "../src/lib/tokens.js";

const run = Math.random().toString(36).slice(2, 8);
const realFetch = globalThis.fetch;
let server;
let metaCalls = 0;

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  globalThis.fetch = async (input, init) => {
    if (new URL(String(input)).hostname === "127.0.0.1") return realFetch(input, init);
    metaCalls += 1;
    return Response.json({ id: "1", success: true });
  };
});

after(async () => {
  globalThis.fetch = realFetch;
  server.close();
  await prisma.organization.deleteMany({ where: { slug: { startsWith: `tenant-${run}` } } });
  await prisma.$disconnect();
});

const organization = (name) => prisma.organization.create({ data: { name, slug: `tenant-${run}-${name}` } });

test("a business id in the request body never replaces the signed-in one", async () => {
  const [mine, other] = [await organization("mine"), await organization("other")];
  const user = await prisma.user.create({
    data: { organizationId: mine.id, email: `${run}@example.test`, name: "Owner", role: "OWNER", passwordHash: "x" },
  });
  const wabaId = `waba-${run}`;
  await prisma.whatsAppAccount.create({
    data: { organizationId: other.id, name: "theirs", wabaId, accessToken: encryptSecret("EAA-theirs") },
  });
  const token = createToken({ userId: user.id, organizationId: mine.id, role: user.role, sessionVersion: user.sessionVersion });
  const send = (method, path, body) =>
    realFetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...body, organizationId: other.id }),
    });

  await send("POST", "/api/ai-agents", { name: "Planted", systemPrompt: "Hello" });
  await send("POST", "/api/whatsapp/accounts", {
    name: "Planted",
    phoneNumberId: `pn-${run}`,
    displayPhoneNumber: "+15550100",
    providerMode: "simulator",
  });
  assert.equal(await prisma.aIAgent.count({ where: { organizationId: other.id } }), 0);
  assert.equal(await prisma.whatsAppPhoneNumber.count({ where: { organizationId: other.id } }), 0);

  const flow = { version: "6.0", screens: [{ id: "A", layout: {} }] };
  const attempts = [
    ["POST", "/api/whatsapp/flows", { name: "Planted", categories: ["OTHER"] }],
    ["PATCH", "/api/whatsapp/flows/9", { name: "Renamed" }],
    ["POST", "/api/whatsapp/flows/9/assets", { flowJson: flow }],
    ["POST", "/api/whatsapp/flows/9/publish", {}],
    ["POST", "/api/whatsapp/flows/9/deprecate", {}],
    ["DELETE", "/api/whatsapp/flows/9", {}],
    ["POST", "/api/whatsapp/templates", { name: "planted", language: "en_US", category: "UTILITY", components: [{ type: "BODY", text: "Hi" }] }],
    ["PATCH", "/api/whatsapp/templates/9", { components: [{ type: "BODY", text: "Hi" }] }],
  ];
  for (const [method, path, body] of attempts) {
    const response = await send(method, path, { ...body, wabaId });
    assert.equal(response.status, 404, `${method} ${path}`);
  }
  assert.equal(metaCalls, 0, "their token was never used");
});
