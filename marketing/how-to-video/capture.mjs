/** Photographs the real app with made-up data. Every API call goes to a scratch server on this computer; nothing reaches Meta, Google or the live site. */
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url)), WEB = "http://localhost:3100", API = "http://localhost:4100", LIVE = "https://whatsapp-agent-1ipz.onrender.com";
const chrome = process.env.CHROME ?? join(homedir(), "Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell");
const dir = await mkdtemp(join(tmpdir(), "shots-"));
const proc = spawn(chrome, ["--remote-debugging-port=0", `--user-data-dir=${dir}`, "--hide-scrollbars", "--force-color-profile=srgb", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const ws = await new Promise((ok) => { let s = ""; proc.stderr.on("data", (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); });
const sock = new WebSocket(ws); await new Promise((ok) => (sock.onopen = ok));
let id = 0; const wait = new Map(), mocks = new Map();
const send = (method, params = {}, sessionId) => new Promise((ok, no) => { wait.set(++id, [ok, no]); sock.send(JSON.stringify({ id, method, params, sessionId })); });
let session; const cdp = (m, p) => send(m, p, session);
const cors = [{ name: "access-control-allow-origin", value: WEB }, { name: "access-control-allow-headers", value: "*, authorization, content-type" }, { name: "access-control-allow-methods", value: "*, PATCH, DELETE, PUT" }, { name: "content-type", value: "application/json" }];
async function serve({ requestId, request }) {
  const path = request.url.slice(LIVE.length); let status = 200, body = "";
  if (request.method === "OPTIONS") status = 204;
  else if (mocks.has(`${request.method} ${path}`)) body = JSON.stringify({ data: mocks.get(`${request.method} ${path}`) });
  else { const h = { "content-type": "application/json", origin: WEB }; const a = request.headers.Authorization ?? request.headers.authorization; if (a) h.authorization = a; const r = await fetch(API + path, { method: request.method, headers: h, body: request.postData }); status = r.status; body = (await r.text()).replace(/http:\/\/(localhost|127\.0\.0\.1):\d+/g, LIVE); }
  await cdp("Fetch.fulfillRequest", { requestId, responseCode: status, responseHeaders: cors, body: Buffer.from(body).toString("base64") }).catch(() => {});
}
sock.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w[1](new Error(m.error.message)) : w[0](m.result); } else if (m.method === "Fetch.requestPaused") serve(m.params).catch((x) => console.error("serve", x.message)); };
const { targetId } = await send("Target.createTarget", { url: "about:blank" }); session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
await cdp("Page.enable"); await cdp("Fetch.enable", { patterns: [{ urlPattern: `${LIVE}/*` }] });
const size = (width = 1180, height = 1000) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
await size(); await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: "light" }] });
await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
  window.confirm=()=>true;
  window.$t=(text,sel='button,a,summary,label,p,span,li,h1,h2,h3')=>[...document.querySelectorAll(sel)].filter(e=>e.offsetParent&&e.textContent.trim().replace(/\\s+/g,' ').includes(text)).sort((a,b)=>a.textContent.length-b.textContent.length)[0];
  window.$card=(title)=>{let e=$t(title,'h1,h2,h3,p,div,span');while(e&&!/rounded-(xl|2xl)/.test(e.className))e=e.parentElement;return e};
  window.$type=(sel,v)=>{const e=document.querySelector(sel);Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,v);e.dispatchEvent(new Event('input',{bubbles:true}))};
  addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent='*{caret-color:transparent!important;animation-duration:0s!important;transition:none!important}[data-sonner-toaster]{display:none!important}';document.head.append(s)});` });
const run = async (x) => { const r = await cdp("Runtime.evaluate", { expression: `(async()=>{${x}})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(x.slice(0, 90) + " → " + (r.exceptionDetails.exception?.description ?? "")); return r.result.value; };
const zz = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (x, what = x) => { for (let i = 0; i < 80; i++) { if (await run(`return !!(${x})`).catch(() => false)) return zz(350); await zz(125); } console.error("PAGE:", await run("return document.body.innerText.slice(0,900)")); throw new Error("never: " + what); };
const go = async (path, text) => { await cdp("Page.navigate", { url: WEB + path }); await until(`$t(${JSON.stringify(text)},'*')`, text); };
const shots = {};
/** el: what to photograph. marks: name → element to be able to point at. */
async function shot(name, el, marks = {}, pad = 0, maxH = 0) {
  const r = await run(`document.activeElement?.blur();const q=(e)=>{const b=e.getBoundingClientRect();return [b.left+scrollX,b.top+scrollY,b.width,b.height]};const el=${el};if(!el)throw new Error('no element');const m={};${Object.entries(marks).map(([k, v]) => `{const e=${v};if(!e)throw new Error('no mark ${k}');m[${JSON.stringify(k)}]=q(e)}`).join("")}return {b:q(el),m,text:document.body.innerText}`);
  if (/localhost|127\.0\.0\.1/.test(r.text)) throw new Error("localhost is visible in " + name);
  let [x, y, w, h] = r.b; x -= pad; y -= pad; w += pad * 2; h += pad * 2; if (maxH) h = Math.min(h, maxH);
  const p = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x, y, width: w, height: h, scale: 1 } });
  await writeFile(join(here, "shots", name + ".png"), Buffer.from(p.data, "base64"));
  shots[name] = { w, h, marks: Object.fromEntries(Object.entries(r.m).map(([k, b]) => [k, [b[0] - x, b[1] - y, b[2], b[3]].map((n) => +n.toFixed(1))])) };
  console.log(name, Math.round(w), Math.round(h));
}
const seed = (...a) => execFileSync("node", [join(here, "seed.mjs"), ...a], { env: process.env, cwd: join(here, "../../server"), stdio: "inherit" });
const signUp = async (email, option) => {
  await run("localStorage.clear()").catch(() => {}); await go("/login", "Create account");
  await run(`const t=[...document.querySelectorAll('[role=tab]')].find(b=>/Create account/.test(b.textContent));t.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}))`); await until("document.querySelector('#organizationName')");
  await run(`$type('#organizationName','Bloom Salon');$type('#name','Asha Menon');$type('#email','${email}');$type('#password',${JSON.stringify("sample-" + "Pass-2026")});document.querySelector('input[value=${option}]').click()`); await zz(300);
};
const noTour = async () => { for (const t of ["Skip", "Not now", "Close", "Leave tour", "End tour"]) await run(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(t)})?.click()`); await zz(250); };
const openStep = (t) => run(`const d=$t(${JSON.stringify(t)},'summary').closest('details');d.open=true`);
const step = (t) => `$t(${JSON.stringify(t)},'summary').closest('details')`;
seed("reset");
try {
  // --- AI included
  await signUp("asha@bloomsalon.example", "ai_included");
  const card = `document.querySelector('[data-slot=card]')`, field = (i) => `document.querySelector('#${i}').parentElement`;
  await shot("signup", card, { tab: `[...document.querySelectorAll('[role=tab]')][1]`, business: field("organizationName"), name: field("name"), options: `document.querySelector('fieldset')`, diy: `document.querySelector('input[value=byok]').closest('label')`, included: `document.querySelector('input[value=ai_included]').closest('label')`, email: field("email"), password: field("password"), create: `document.querySelector('button[type=submit]')` });
  await run("document.querySelector('input[value=byok]').click()"); await zz(300);
  await shot("signup-diy", card, { tab: `[...document.querySelectorAll('[role=tab]')][1]`, business: field("organizationName"), name: field("name"), diy: `document.querySelector('input[value=byok]').closest('label')`, email: field("email"), password: field("password"), create: `document.querySelector('button[type=submit]')` });
  await run("document.querySelector('input[value=ai_included]').click()"); await zz(200);
  await size(620, 1000); // narrow, so that the words are large in the video
  await run("document.querySelector('button[type=submit]').click()"); await until("$t('Your steps','*')"); await noTour();
  await shot("guide-waiting", `$card('Your steps')`, { ai: step("We switch on the AI for you"), progress: `$t('done','p,div')` });
  await run(`${step("We switch on the AI for you")}.open=true;${step("Create your Meta app")}.open=false`);
  await shot("ai-waiting", `$card('Your steps')`, { ai: step("We switch on the AI for you") });
  seed("included", "asha@bloomsalon.example"); await go("/setup", "Your steps"); await noTour(); await run(`${step("AI included")}.open=true;${step("Create your Meta app")}.open=false`);
  await shot("ai-included", `$card('Your steps')`, { ai: step("AI included") });
  await go("/settings/team", "Add a team member"); await noTour();
  await run("$type('#member-name','WhatsApp Agent setup');$type('#member-email','setup@whatsapp-agent.example');$type('#member-password','sample-only-0000');document.querySelector('#member-role').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerType:'mouse'}))"); await until("$t('Admin','[role=option]')");
  await run("const o=$t('Admin','[role=option]');o.focus();o.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))"); await until("document.querySelector('#member-role').textContent.includes('Admin')");
  await shot("team", `document.querySelector('#member-name').closest('[data-slot=card]')`, { name: field("member-name"), role: field("member-role"), email: field("member-email"), password: field("member-password"), add: `$t('Add member','button')` });
  // --- Do it yourself
  const me = "hello@bloomsalon.example"; await signUp(me, "byok"); await run("document.querySelector('button[type=submit]').click()"); await until("$t('Your steps','*')"); await noTour();
  await shot("guide", `$card('Your steps')`, { next: step("Add your AI key"), progress: `$t('done','p,div')` });
  await go("/settings/ai", "API key"); await noTour(); await run(`document.querySelector('details').open=false;$type('#ai-key','AIza-sample-only-not-a-key-0000')`); await zz(200);
  const aiForm = `$card('AI provider')??document.querySelector('form').closest('[data-slot=card]')`;
  const aiCard = `document.querySelector('#ai-key').closest('[data-slot=card]')`;
  await shot("ai-key", aiCard, { service: `document.querySelector('#ai-service').parentElement`, key: `document.querySelector('#ai-key').parentElement.parentElement`, model: field("ai-model"), save: `$t('Save and test','button')` });
  mocks.set("POST /api/settings/test-ai", { ok: true, provider: "openai", model: "gemini-3.5-flash-lite" });
  await run("$t('Save and test','button').click()"); await until("$t('Working.','p')"); await run("document.querySelector('form details').open=false");
  await shot("ai-works", `$t('Working.','p')`, {}, 14);
  // --- connect
  await go("/whatsapp/connection", "Connect a real number"); await noTour();
  const S1 = "Create your Meta app and paste its keys", S2 = "Choose your number", S3 = "Let Meta send messages here", S4 = "Send your number a WhatsApp message";
  const only = (t) => run(`for(const s of ${JSON.stringify([S1, S2, S3, S4])}){const d=$t(s,'summary').closest('details');d.open=s===${JSON.stringify(t)}}`);
  await only(S1); await run(`$type('#wa-token','EAA-sample-only');$type('#wa-secret','0123456789abcdef0123456789abcdef')`); await zz(200);
  const f = (i) => `document.querySelector('#${i}').parentElement.parentElement`;
  await shot("keys", step(S1), { token: f("wa-token"), secret: f("wa-secret"), save: `$t('Save keys','button')` });
  await run("$t('Save keys','button').click()"); await until("$t('Saved','span')&&document.querySelector('#wa-token').value===''"); 
  await only(S2); await run("$type('#waba-id','104200000000142')");
  mocks.set("POST /api/whatsapp/meta/discover", { waba: { id: "104200000000142" }, phoneNumbers: [{ phoneNumberId: "105500000000142", displayPhoneNumber: "+1 555-010-0142", verifiedName: "Bloom Salon" }], connectedPhoneNumberIds: [] });
  await run("$t('Find numbers','button').click()"); await until("$t('Bloom Salon','li')");
  await shot("number", step(S2), { id: `document.querySelector('#waba-id').parentElement`, find: `$t('Find numbers','button')`, connect: `$t('Connect','li button')` });
  seed("number", me, "PENDING"); await go("/whatsapp/connection", "Your numbers"); await run("$type('input[id^=pin-]','482913')");
  await shot("pin", `$card('Your numbers')`, { pin: `document.querySelector('input[id^=pin-]').closest('form')` });
  seed("active", me); await go("/whatsapp/connection", "Your numbers"); await shot("connected", `$card('Your numbers')`, { ok: `$t('Connected','span')` });
  await only(S3); await run("$t('verify token','button').click()"); await until("$t('Copy it now','p')"); await run(`${step(S3)}.querySelector('details').open=false`);
  const cp = (l) => `$t(${JSON.stringify(l)},'p').parentElement`;
  await shot("incoming", step(S3), { url: cp("Callback URL"), token: cp("Verify token"), turn: `$t('Turn on incoming messages','button')` });
  await only(S4); await shot("waiting-msg", step(S4), { wait: `$t('Waiting for the first message','p')` });
  seed("chat", me); await go("/whatsapp/connection", "Your numbers"); await only(S4); await shot("arrived", step(S4), { ok: `$t('Last message','p')` });
  // --- teach and go live
  await go("/knowledge", "Knowledge"); await noTour(); await until("document.querySelector('textarea')");
  await run("$t('Prices','button').click()"); await until("document.querySelector('#kb-body').value");
  await run("$type('#kb-body','Our prices:\\n- Haircut: $30 (45 minutes)\\n- Hair colour: from $80\\n- Manicure: $25\\n\\nHow to pay: cash or card')"); await zz(200);
  await shot("knowledge", `document.querySelector('#kb-body').closest('[data-slot=card]')`, { title: `document.querySelector('#kb-title').parentElement`, body: `document.querySelector('#kb-body').parentElement`, save: `$t('Save','button')` });
  await run("$t('Save','button').click()"); await zz(700);
  await go("/whatsapp", "What runs automatically"); await noTour(); await run("const s=[...document.querySelectorAll('[role=switch]')][0];if(s.getAttribute('aria-checked')==='false')s.click()"); await zz(900);
  await shot("replies", `$card('What runs automatically')`, { ai: `$t('AI replies','li')` });
  await size(1360, 860); await go("/inbox", "Maya"); await noTour(); await run("$t('Maya','button,a,li')?.click()"); await zz(1500);
  await shot("inbox", "document.querySelector('main')", { take: `$t('Take over','button')`, chat: `$t('Can I talk to a person please?','p,div,span')` }, 0, 860);
} finally { await writeFile(join(here, "shots.json"), JSON.stringify(shots, null, 1)); const gone = new Promise((r) => proc.once("exit", r)); proc.kill(); await gone; await rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
