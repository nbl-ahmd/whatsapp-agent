import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { registerOrganization } from "../src/services/auth/service.js";

process.env.ENCRYPTION_KEY ??= "test-encryption-key";

after(() => prisma.$disconnect());

const MB = 1024 * 1024;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("a photo")]);
const PDF = Buffer.from("%PDF-1.7 an invoice");
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const json = (body, status = 200) => Response.json(body, { status });

/** Stands in for Meta; calls to our own server go through. */
function fakeMeta(t, { onUpload, onSend } = {}) {
  const calls = { uploads: [], sent: [] };
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1")) return original(input, init);
    if (url.endsWith("/media")) {
      const file = init.body.get("file");
      calls.uploads.push({
        url,
        token: init.headers.Authorization,
        type: init.body.get("type"),
        name: file.name,
        fileType: file.type,
        bytes: Buffer.from(await file.arrayBuffer()),
      });
      return onUpload?.() ?? json({ id: `meta-file-${calls.uploads.length}` });
    }
    if (url.endsWith("/messages")) {
      const payload = JSON.parse(init.body);
      if (payload.status) return json({ success: true });
      calls.sent.push(payload);
      return (await onSend?.()) ?? json({ messages: [{ id: `wamid.${Math.random()}` }] });
    }
    throw new Error(`Unexpected call to ${url}`);
  };
  return calls;
}

async function startServer(t) {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function tenant(t, base, { providerMode = "meta", displayPhoneNumber = "+15550177", instagram = false } = {}) {
  const label = Math.random().toString(36).slice(2, 10);
  const { token, organization } = await registerOrganization({
    organizationName: `Files ${label}`, name: "Owner", email: `files-${label}@example.test`, password: "first-password",
  });
  const organizationId = organization.id;
  t.after(() => prisma.organization.deleteMany({ where: { id: organizationId } }));
  const account = await prisma.whatsAppAccount.create({
    data: { organizationId, name: "Files", wabaId: `waba-${label}`, accessToken: encryptSecret(`token-${label}`), status: "ACTIVE" },
  });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId, whatsappAccountId: account.id, phoneNumberId: `number-${label}`, displayPhoneNumber, providerMode, status: "CONNECTED",
    },
  });
  const instagramAccount = instagram
    ? await prisma.instagramAccount.create({
        data: { organizationId, igUserId: `ig-${label}`, username: `shop_${label}`, accessToken: encryptSecret("ig"), status: "connected" },
      })
    : null;
  const chat = async (who) => {
    const contact = await prisma.contact.create({ data: { organizationId, waId: `1555${who}${label}` } });
    return prisma.conversation.create({
      data: { organizationId, contactId: contact.id, ...(instagram ? { channel: "instagram", instagramAccountId: instagramAccount.id } : { phoneNumberId: number.id }) },
    });
  };
  const call = async (path, options) => {
    const response = await fetch(`${base}/api${path}`, {
      ...options,
      headers: { authorization: `Bearer ${token}`, ...options?.headers },
    });
    const body = await response.json();
    return { status: response.status, data: body.data, error: body.error };
  };
  const conversation = await chat("a");
  return {
    label,
    organizationId,
    conversation,
    chat,
    call,
    upload: (body, type, conversationId = conversation.id) =>
      call(`/conversations/${conversationId}/attachments`, { method: "POST", headers: { "content-type": type }, body, duplex: "half" }),
    reply: (body, conversationId = conversation.id) =>
      call(`/conversations/${conversationId}/messages`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }),
    messages: () => prisma.message.findMany({ where: { organizationId } }),
  };
}

const leftovers = async () => (await readdir(tmpdir())).filter((name) => name.startsWith("attachment-")).length;

test("a photo is stored with Meta under the business's own token, then sent by id with its caption", async (t) => {
  const meta = fakeMeta(t);
  const shop = await tenant(t, await startServer(t));
  const before = await leftovers();

  const uploaded = await shop.upload(JPEG, "image/jpeg");
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.data.type, "image");
  assert.ok(!JSON.stringify(uploaded.data).includes("meta-file"), "Meta's id stays on the server");
  const [file] = meta.uploads;
  assert.match(file.url, new RegExp(`/number-${shop.label}/media$`));
  assert.equal(file.token, `Bearer token-${shop.label}`);
  assert.deepEqual([file.type, file.fileType, file.name], ["image/jpeg", "image/jpeg", "file.jpg"]);
  assert.deepEqual(file.bytes, JPEG);
  assert.equal(await leftovers(), before, "no copy is left on disk");
  assert.equal((await shop.messages()).length, 0, "nothing is sent by uploading");

  const sent = await shop.reply({ type: "image", media: { upload: uploaded.data.upload, caption: "Your room" } });
  assert.equal(sent.status, 201);
  assert.deepEqual(meta.sent[0].image, { id: "meta-file-1", caption: "Your room" });
  assert.equal(sent.data.message.status, "sent");
  const chat = await prisma.conversation.findUnique({ where: { id: shop.conversation.id } });
  assert.equal(chat.mode, "human");
  assert.equal(chat.lastMessagePreview, "Your room");
});

test("a document keeps its own name, and the ticket decides what it is sent as", async (t) => {
  const meta = fakeMeta(t);
  const shop = await tenant(t, await startServer(t));
  const { data } = await shop.upload(PDF, "application/pdf");
  await shop.reply({ type: "image", media: { upload: data.upload, filename: "Invoice മെയ്.pdf" } });
  assert.deepEqual(meta.sent[0].document, { id: "meta-file-1", filename: "Invoice മെയ്.pdf" });
});

test("only the kinds and sizes WhatsApp takes are accepted", async (t) => {
  const meta = fakeMeta(t);
  const shop = await tenant(t, await startServer(t));
  const before = await leftovers();
  const refused = async (body, type, reason) => {
    const { status, error } = await shop.upload(body, type);
    assert.equal(status, 400, `${type} ${error?.message}`);
    assert.match(error.message, reason);
  };
  await refused(JPEG, "image/gif", /cannot send this kind/);
  await refused(JPEG, "image/heic", /cannot send this kind/);
  await refused(Buffer.from("{}"), "application/json", /cannot send this kind/);
  await refused(Buffer.from("<script>"), "text/html", /cannot send this kind/);
  await refused(JPEG, "constructor", /cannot send this kind/);
  await refused(Buffer.from("<html>"), "image/jpeg", /damaged/);
  await refused(JPEG, "image/png", /damaged/);
  await refused(Buffer.from("MZ program"), "application/pdf", /damaged/);
  await refused(PDF, DOCX, /damaged/);
  await refused(Buffer.from([65, 0, 66]), "text/plain", /damaged/);
  await refused(Buffer.alloc(0), "image/jpeg", /empty/);

  const photo = (size) => Buffer.concat([JPEG, Buffer.alloc(size - JPEG.length)]);
  await refused(photo(5 * MB + 1), "image/jpeg", /up to 5 MB/);
  // Without a declared length, only counting can catch it.
  const stream = new Blob([photo(6 * MB)]).stream();
  await refused(stream, "image/jpeg", /up to 5 MB/);
  assert.equal(meta.uploads.length, 0, "nothing refused reaches Meta");

  assert.equal((await shop.upload(photo(5 * MB), "image/jpeg")).status, 201);
  assert.equal(meta.uploads[0].bytes.length, 5 * MB);
  const large = Buffer.concat([PDF, Buffer.alloc(6 * MB)]);
  assert.equal((await shop.upload(large, "application/pdf")).status, 201, "documents may be larger than photos");
  assert.equal((await shop.upload(Buffer.from("PK\u0003\u0004 words"), DOCX)).status, 201);
  assert.equal((await shop.upload(Buffer.from("വില 500"), "text/plain; charset=utf-8")).status, 201);
  assert.equal(await leftovers(), before);
});

test("another business can neither upload to a chat nor send a file from it", async (t) => {
  const meta = fakeMeta(t);
  const base = await startServer(t);
  const [shop, rival] = [await tenant(t, base), await tenant(t, base)];

  assert.equal((await rival.upload(JPEG, "image/jpeg", shop.conversation.id)).status, 404);
  assert.equal(meta.uploads.length, 0);
  const anonymous = await fetch(`${base}/api/conversations/${shop.conversation.id}/attachments`, {
    method: "POST", headers: { "content-type": "image/jpeg" }, body: JPEG,
  });
  assert.equal(anonymous.status, 401);

  const { upload } = (await shop.upload(JPEG, "image/jpeg")).data;
  const refused = async (who, media, conversationId) => {
    const { status } = await who.reply({ type: "image", media }, conversationId);
    assert.equal(status, 400);
  };
  await refused(rival, { upload });
  await refused(shop, { upload }, (await shop.chat("b")).id);
  await refused(shop, { upload: `${upload.slice(0, -6)}AAAA==` });
  await refused(shop, { upload: 7 });
  const ticket = {
    kind: "attachment", organizationId: rival.organizationId, conversationId: rival.conversation.id,
    mediaId: "meta-file-1", type: "image", expiresAt: Date.now() + 60_000,
  };
  await refused(rival, { upload: JSON.stringify(ticket) });
  await refused(rival, { upload: encryptSecret(JSON.stringify({ ...ticket, expiresAt: Date.now() - 1 })) });
  await refused(rival, { id: "meta-file-1" });
  assert.equal(meta.sent.length, 0);

  // Reading a sent file back is limited to its own business too.
  const { data } = await shop.reply({ type: "image", media: { upload } });
  assert.equal((await rival.call(`/whatsapp/media/${data.message.id}`)).status, 404);
});

test("sending again after a lost answer does not reach the customer twice", async (t) => {
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  const meta = fakeMeta(t, { onSend: () => waiting });
  const shop = await tenant(t, await startServer(t));
  const { upload } = (await shop.upload(JPEG, "image/jpeg")).data;
  const message = { type: "image", media: { upload }, clientMessageId: "one-press" };

  const first = shop.reply(message);
  while (!meta.sent.length) await new Promise((resolve) => setTimeout(resolve, 10));
  const meanwhile = await shop.reply(message);
  assert.equal(meanwhile.status, 409);
  assert.equal(meanwhile.error.details.sending, true, "the inbox must keep the same id for the next try");
  release();
  const [done, again] = [await first, await shop.reply(message)];
  assert.equal(again.data.message.id, done.data.message.id);
  assert.equal(meta.sent.length, 1);
  assert.equal((await shop.messages()).length, 1);
});

test("a failed upload sends nothing and says it is safe to try again", async (t) => {
  let answer = () => { throw new TypeError("fetch failed"); };
  const meta = fakeMeta(t, { onUpload: () => answer() });
  const shop = await tenant(t, await startServer(t));
  const lost = await shop.upload(JPEG, "image/jpeg");
  assert.equal(lost.status, 502);
  assert.match(lost.error.message, /nothing was sent. Try again/);
  answer = () => json({ error: { message: "Unsupported file", code: 131053 } }, 400);
  assert.match((await shop.upload(JPEG, "image/jpeg")).error.message, /Unsupported file/);
  assert.equal(meta.sent.length, 0);
  assert.equal((await shop.messages()).length, 0);
});

test("a caption that is too long is refused, not cut", async (t) => {
  const meta = fakeMeta(t);
  const shop = await tenant(t, await startServer(t));
  const { upload } = (await shop.upload(JPEG, "image/jpeg")).data;
  const { status, error } = await shop.reply({ type: "image", media: { upload, caption: "x".repeat(1025) } });
  assert.equal(status, 400);
  assert.match(error.message, /at most 1024/);
  assert.equal(meta.sent.length, 0);
});

test("practice numbers work without Meta; blocked numbers and Instagram are refused", async (t) => {
  const meta = fakeMeta(t);
  const base = await startServer(t);
  const practice = await tenant(t, base, { providerMode: "simulator" });
  const { upload } = (await practice.upload(PDF, "application/pdf")).data;
  const { data } = await practice.reply({ type: "document", media: { upload, filename: "a.pdf" } });
  assert.equal(data.message.status, "sent");
  assert.match((await practice.call(`/whatsapp/media/${data.message.id}`)).error.message, /practice number/);

  const before = env.meta.blockedNumbers;
  t.after(() => { env.meta.blockedNumbers = before; });
  env.meta.blockedNumbers = "15550188";
  const blocked = await tenant(t, base, { displayPhoneNumber: "+1 555 0188" });
  assert.match((await blocked.upload(JPEG, "image/jpeg")).error.message, /blocked/);
  const instagram = await tenant(t, base, { instagram: true });
  assert.match((await instagram.upload(JPEG, "image/jpeg")).error.message, /Instagram/);
  assert.equal(meta.uploads.length, 0);
});

test("templates still go out from the same box", async (t) => {
  const meta = fakeMeta(t);
  const shop = await tenant(t, await startServer(t));
  const { status } = await shop.reply({ type: "template", template: { name: "order_update", language: "en_US" } });
  assert.equal(status, 201);
  assert.deepEqual(meta.sent[0].template, { name: "order_update", language: { code: "en_US" } });
});
