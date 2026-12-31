/** node stills.mjs client|self: out/<deck>/b-000.png… (one per spoken line) and the PDF of the same slides. */
import { spawn } from "node:child_process"; import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises"; import { homedir, tmpdir } from "node:os";
import { join, dirname, resolve, extname } from "node:path"; import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url)), types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2" };
const chrome = process.env.CHROME ?? join(homedir(), "Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell");
const server = createServer(async (q, r) => { const p = resolve(here, "." + new URL(q.url, "http://x").pathname); try { if (!p.startsWith(here)) throw 0; const b = await readFile(p); r.writeHead(200, { "content-type": types[extname(p)] ?? "application/octet-stream" }).end(b); } catch { r.writeHead(404).end(); } }).listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok)); const { decks } = await import("./decks.js"), deck = process.argv[2], pics = join(here, "out", deck), pdfFile = join(here, "out", decks[deck].file + ".pdf"); await mkdir(pics, { recursive: true });
async function tab() {
  const dir = await mkdtemp(join(tmpdir(), "slides-")), proc = spawn(chrome, ["--remote-debugging-port=0", `--user-data-dir=${dir}`, "--hide-scrollbars", "--force-color-profile=srgb", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const ws = await new Promise((ok) => { let s = ""; proc.stderr.on("data", (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); }); const sock = new WebSocket(ws); await new Promise((ok) => (sock.onopen = ok));
  let id = 0; const wait = new Map(); sock.onmessage = (e) => { const m = JSON.parse(e.data), w = wait.get(m.id); if (w) { wait.delete(m.id); m.error ? w[1](new Error(m.error.message)) : w[0](m.result); } };
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { wait.set(++id, [ok, no]); sock.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" }), { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }), cdp = (m, p) => send(m, p, sessionId);
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }); await cdp("Page.enable"); await cdp("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/index.html?deck=${deck}` });
  const run = async (expression) => { const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  for (let i = 0; !(await run("window.ready===true")); i++) { if (i > 80) throw new Error("page not ready"); await new Promise((r) => setTimeout(r, 100)); }
  return { cdp, run, close: async () => { const gone = new Promise((r) => proc.once("exit", r)); proc.kill(); await gone; await rm(dir, { recursive: true, force: true, maxRetries: 5 }); } };
}
const JOBS = 3, tabs = await Promise.all(Array.from({ length: JOBS }, tab)), n = await tabs[0].run("count"); let bad = 0;
await Promise.all(tabs.map(async (t, j) => {
  for (let i = j; i < n; i += JOBS) { const b = await t.run(`show(${i})`); if (b.length) { bad++; console.log(i, b.join(" | ")); } const p = await t.cdp("Page.captureScreenshot", { format: "png" }); await writeFile(join(pics, `b-${String(i).padStart(3, "0")}.png`), Buffer.from(p.data, "base64")); }
  if (j === 0) { const pages = await t.run("pdf()"); const p = await t.cdp("Page.printToPDF", { printBackground: true, preferCSSPageSize: true }); await writeFile(pdfFile, Buffer.from(p.data, "base64")); console.log("pdf pages", pages); }
  await t.close();
}));
server.close(); console.log(n, "pictures,", bad, "with layout problems");
