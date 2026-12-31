/** Renders the film frame by frame with a headless Chromium. node render.mjs [--fps 60] [--jobs 5] [--stills 1,2.5] [--scale .5] */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile, rm, mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, "../..");
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const fps = +arg("fps", 60), jobs = +arg("jobs", 5), stills = arg("stills"), out = arg("out", join(here, "out")), scale = +arg("scale", 1), lang = arg("lang", "");
const chrome = process.env.CHROME ?? join(homedir(), "Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".ttf": "font/ttf" };
// Only this folder and the demo pictures are served, and only to this computer.
const server = createServer(async (q, r) => { const p = resolve(root, "." + decodeURIComponent(new URL(q.url, "http://x").pathname)); if (!p.startsWith(here + "/") && !p.startsWith(join(root, "public/demo") + "/")) return r.writeHead(404).end(); try { const b = await readFile(p); r.writeHead(200, { "content-type": types[extname(p)] ?? "application/octet-stream" }).end(b); } catch { r.writeHead(404).end(); } }).listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));
const url = `http://127.0.0.1:${server.address().port}/marketing/launch-video/index.html${lang ? `?lang=${lang}` : ""}`;
await mkdir(out, { recursive: true });

async function browser() {
  const dir = await mkdtemp(join(tmpdir(), "film-"));
  const proc = spawn(chrome, ["--remote-debugging-port=0", `--user-data-dir=${dir}`, "--hide-scrollbars", "--force-color-profile=srgb", "--window-size=1920,1080", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const ws = await new Promise((ok, no) => { let s = ""; proc.stderr.on("data", (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); proc.once("exit", () => no(new Error("Chromium stopped: " + s))); });
  const sock = new WebSocket(ws); await new Promise((ok) => (sock.onopen = ok));
  let id = 0; const wait = new Map(); sock.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w[1](new Error(m.error.message)) : w[0](m.result); } };
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { wait.set(++id, [ok, no]); sock.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" }), { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (m, p) => send(m, p, sessionId);
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: scale, mobile: false });
  await cdp("Page.enable"); await cdp("Page.navigate", { url });
  const run = async (expression) => { const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  for (let i = 0; !(await run("window.ready===true").catch(() => false)); i++) { if (i > 150) throw new Error("The page did not get ready: " + (await run("import('./film.js').then(()=>'loaded',e=>String(e.stack))"))); await new Promise((r) => setTimeout(r, 100)); }
  const shot = async (t, format = "jpeg") => { await run(`film.seek(${t})`); const r = await cdp("Page.captureScreenshot", { format, quality: format === "jpeg" ? 97 : undefined, optimizeForSpeed: true }); return Buffer.from(r.data, "base64"); };
  return { run, shot, close: async () => { const gone = new Promise((r) => proc.once("exit", r)); proc.kill(); await gone; await rm(dir, { recursive: true, force: true, maxRetries: 5 }); } };
}

if (stills) {
  const times = stills.split(",").map(Number), n = Math.min(jobs, times.length);
  await Promise.all(Array.from({ length: n }, async (_, j) => { const b = await browser(); for (let i = j; i < times.length; i += n) await writeFile(join(out, `still-${String(i).padStart(2, "0")}-${times[i].toFixed(2)}.jpg`), await b.shot(times[i])); await b.close(); }));
} else {
  const total = Math.round(JSON.parse(await readFile(join(here, lang, "timeline.json"))).duration * fps), per = Math.ceil(total / jobs), t0 = Date.now();
  await Promise.all(Array.from({ length: jobs }, async (_, j) => {
    const b = await browser();
    const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(fps), "-i", "-", "-vf", "scale=in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-threads", "2", "-g", String(fps * 2), "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", join(out, `part-${j}.mp4`)], { stdio: ["pipe", "inherit", "inherit"] });
    const done = new Promise((ok, no) => ff.once("exit", (c) => (c ? no(new Error("ffmpeg " + c)) : ok())));
    for (let f = j * per; f < Math.min(total, (j + 1) * per); f++) if (!ff.stdin.write(await b.shot(f / fps))) await new Promise((r) => ff.stdin.once("drain", r));
    ff.stdin.end(); await done; await b.close();
  }));
  await writeFile(join(out, "parts.txt"), Array.from({ length: jobs }, (_, j) => `file 'part-${j}.mp4'`).join("\n"));
  console.log(`${total} frames in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
server.close();
