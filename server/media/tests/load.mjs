// Measures what a call costs this machine: `node media/tests/load.mjs [seconds]`.
// The whole server is started as on Render; only Meta and Google are stand-ins.
import { execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { Caller, fakeGemini, until, wait } from "./helpers.js";

const SECONDS = Number(process.argv[2] || 20);
const caller = new Caller({ pitches: [880], speaks: 440 });
// Google's part is instant here, so what is measured is ours: answers when the
// caller goes quiet, and stops when they speak over it.
let google = null;
const gemini = await fakeGemini(async (session) => {
  google = session;
  let speaking = true;
  session.onSound = (loud) => {
    if (loud === speaking) return;
    speaking = loud;
    if (loud) return session.interrupt();
    if (session.withWords) session.hear("Is Friday free?");
    session.say(880, SECONDS + 5, "Yes.");
    session.done();
  };
  await until(() => session.texts.length, "the greeting request", 60_000).catch(() => {});
  if (!session.texts.length) return;
  session.say(880, SECONDS + 5, "Hello.");
  session.done();
});
const actions = [];
const graph = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks) || "{}");
  actions.push(body.action);
  if (body.action === "pre_accept") await caller.accept(body.session.sdp);
  res.writeHead(200, { "content-type": "application/json" }).end('{"success":true}');
}).listen(0, "127.0.0.1");
await once(graph, "listening");

const PORT = "4188";
Object.assign(process.env, { ENCRYPTION_KEY: "test-encryption-key", AUTH_SECRET: "x".repeat(40) });
// LOAD_CGROUP is a Linux control group to run the server in, to copy a small host.
const { LOAD_CGROUP } = process.env;
const api = spawn("sh", ["-c", `${LOAD_CGROUP ? `echo $$ > ${LOAD_CGROUP}/cgroup.procs; ` : ""}exec node src/server.js`], {
  env: {
    ...process.env, PORT, HOST: "127.0.0.1", NODE_ENV: "production", FRONTEND_URL: "https://example.test",
    AI_PROVIDER: "openai", AI_API_KEY: "stand-in", AI_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai",
    GEMINI_LIVE_URL: gemini.url, WHATSAPP_GRAPH_API_BASE_URL: `http://127.0.0.1:${graph.address().port}`,
  },
});
let log = "";
for (const stream of [api.stdout, api.stderr]) stream.on("data", (data) => (log += data));
await until(() => /Voice calls (are ready|cannot)/.test(log), "the self-check", 60_000).catch(() => console.log(log));
console.log(log.split("\n").filter((line) => /Voice calls|error/.test(line)).join("\n"));

const { prisma } = await import("../../src/db/prisma.js");
const { encryptSecret } = await import("../../src/lib/crypto.js");
const tag = Math.random().toString(36).slice(2, 10);
const { id: organizationId } = await prisma.organization.create({
  data: { name: "Load", slug: `load-${tag}`, plan: "unlimited", settings: { callsAllowed: true, channels: { whatsapp: { calls: true } } } },
});
await prisma.aIAgent.create({ data: { organizationId, name: "Agent", isActive: true } });
const account = await prisma.whatsAppAccount.create({
  data: { organizationId, name: "a", status: "ACTIVE", accessToken: encryptSecret("t"), appSecret: encryptSecret("s") },
});
await prisma.whatsAppPhoneNumber.create({
  data: { organizationId, whatsappAccountId: account.id, phoneNumberId: tag, displayPhoneNumber: "+15550177", status: "CONNECTED" },
});
const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "calls", value: {
  metadata: { phone_number_id: tag }, contacts: [{ wa_id: "15550188" }],
  calls: [{ id: `wacid.${tag}`, event: "connect", from: "15550188", direction: "USER_INITIATED", timestamp: String(Math.floor(Date.now() / 1000)), session: { sdp_type: "offer", sdp: await caller.offer() } }],
} }] }] });
const started = Date.now();
await fetch(`http://127.0.0.1:${PORT}/api/webhooks/whatsapp`, {
  method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", "s").update(body).digest("hex")}` },
});
await until(() => caller.ear.heard.has(880), "the AI's voice", 40_000);
console.log(`answered after ${Date.now() - started} ms`);

const processes = () => execFileSync("ps", ["-axo", "pid=,ppid=,rss=,time="]).toString().trim().split("\n").map((line) => line.trim().split(/\s+/))
  .filter(([pid, ppid]) => Number(pid) === api.pid || Number(ppid) === api.pid)
  .map(([pid, , rss, time]) => ({ who: Number(pid) === api.pid ? "api" : "sound", mb: Math.round(rss / 1024), cpu: time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) }));
const heardSince = async (loud) => {
  let last = performance.now();
  caller.sink.ondata = ({ samples }) => {
    if (samples.some((sample) => Math.abs(sample) > 1_000) === loud) last = Math.min(last, performance.now());
  };
  last = Infinity;
  await until(() => last < Infinity, loud ? "the answer" : "silence", 20_000);
  return last;
};
for (const withWords of [true, false, true]) {
  google.withWords = withWords;
  caller.talking = true;
  await wait(1_500);
  let at = performance.now();
  caller.talking = false;
  const replied = await heardSince(true);
  console.log(`reply ${Math.round(replied - at)} ms after the caller stopped, words ${withWords ? "on time" : "missing"}`);
  await wait(1_500);
  at = performance.now();
  caller.talking = true;
  console.log(`quiet ${Math.round((await heardSince(false)) - at)} ms after being spoken over`);
}
caller.talking = false;
await heardSince(true);

// Gaps are what a caller hears as stutter.
let frames = 0;
let silent = 0;
caller.sink.ondata = ({ samples }) => {
  frames += 1;
  if (samples.every((sample) => Math.abs(sample) < 50)) silent += 1;
};
const before = processes();
await wait(SECONDS * 1000);
for (const now of processes()) {
  console.log(`${now.who}: ${(((now.cpu - before.find(({ who }) => who === now.who).cpu) / SECONDS) * 100).toFixed(1)}% of one core, ${now.mb} MB`);
}
console.log(`sound: ${frames} frames in ${SECONDS} s (${SECONDS * 100} expected), ${silent} silent`);

api.kill("SIGTERM");
const at = Date.now();
await once(api, "exit");
const call = await prisma.message.findUnique({ where: { externalMessageId: `wacid.${tag}` } });
console.log(`stopped in ${Date.now() - at} ms; call: ${call.context.call.state}; told Meta: ${actions.join(", ")}`);
console.log(log.split("\n").filter((line) => /Call ended/.test(line)).join("\n"));
await prisma.organization.delete({ where: { id: organizationId } });
process.exit(0);
