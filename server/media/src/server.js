import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { Call } from "./call.js";
import { openGeminiLive } from "./gemini-live.js";
import { answerCall } from "./peer.js";

/**
 * The API tells this service to answer, start and end calls; this service tells
 * the API what was said and which tool to run. It holds no database access, no
 * Meta token and no idea which business a call belongs to.
 */

const MAX_BODY = 512 * 1024;
const CONNECT_WAIT_MS = 8_000;
const REPORT_MS = 20_000;

const digest = (value) => createHash("sha256").update(String(value ?? "")).digest();

function log(level, message, details = {}) {
  console.log(JSON.stringify({ level, message, at: new Date().toISOString(), ...details }));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("Too large"), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return size ? JSON.parse(Buffer.concat(chunks)) : {};
  } catch {
    throw Object.assign(new Error("Invalid JSON"), { status: 400 });
  }
}

export function createMediaServer({ secret, apiUrl, gemini, maxCalls = 10, maxCallSeconds = 600, holdMs }) {
  if (!secret || secret.length < 32) throw new Error("CALLS_MEDIA_SECRET must be at least 32 characters");
  if (!apiUrl) throw new Error("API_URL is required");
  if (!gemini?.apiKey) throw new Error("GEMINI_API_KEY is required");

  const calls = new Map();
  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();
  const expected = digest(`Bearer ${secret}`);

  async function report(event) {
    // Losing "ended" would leave Meta's side of the call open.
    const attempts = event.type === "ended" ? 3 : 1;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const response = await fetch(`${apiUrl.replace(/\/$/, "")}/api/calls/events`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
          body: JSON.stringify(event),
          redirect: "error",
          signal: AbortSignal.timeout(REPORT_MS),
        });
        if (!response.ok) throw new Error(`API answered ${response.status}`);
        return (await response.json()).data ?? {};
      } catch (error) {
        if (attempt >= attempts) {
          log("error", "Could not tell the API", { callId: event.callId, type: event.type, error: error.message });
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
      }
    }
  }

  async function open({ callId, sdp, brief }) {
    if (!callId || !sdp || !brief?.instructions || !brief.greeting || !brief.fixedLine) {
      throw Object.assign(new Error("callId, sdp and brief are required"), { status: 400 });
    }
    if (calls.has(callId)) throw Object.assign(new Error("Call already open"), { status: 409 });
    if (calls.size >= maxCalls) throw Object.assign(new Error("Too many calls"), { status: 503 });
    const call = new Call({
      id: callId,
      brief,
      report,
      holdMs,
      maxMs: maxCallSeconds * 1000,
      answer: answerCall,
      openModel: (options) => openGeminiLive({ ...gemini, ...options }),
      onEnd: (reason, { turns, interruptions }) => {
        calls.delete(callId);
        // Milliseconds only, never words. `lag` is how late this process itself runs.
        const lag = Math.round(delay.percentile(95) / 1e6);
        log("info", "Call ended", { callId, reason, interruptions, lag, turns: turns.map(({ quiet, held }) => `${quiet}/${held}`).join(" ") });
      },
    });
    calls.set(callId, call);
    if (calls.size === 1) delay.reset();
    try {
      const answer = await call.prepare(sdp);
      log("info", "Call ready", { callId });
      return { sdp: answer };
    } catch (error) {
      calls.delete(callId);
      throw error;
    }
  }

  async function route(request) {
    const path = new URL(request.url, "http://media").pathname;
    if (request.method === "GET" && path === "/health") return { ok: true, calls: calls.size };
    if (!timingSafeEqual(digest(request.headers.authorization), expected)) {
      throw Object.assign(new Error("Unauthorized"), { status: 401 });
    }
    if (request.method === "POST" && path === "/calls") return open(await readJson(request));

    const [, id, action] = path.match(/^\/calls\/([^/]+)(?:\/(connected|start))?$/) ?? [];
    const call = id && calls.get(decodeURIComponent(id));
    if (!call) throw Object.assign(new Error("No such call"), { status: 404 });
    if (request.method === "DELETE" && !action) {
      // Not awaited: saying goodbye to the API must not hold up the API's own request.
      void call.end("hung-up");
      return { ended: true };
    }
    if (request.method === "POST" && action === "connected") {
      const late = new Promise((resolve) => setTimeout(resolve, CONNECT_WAIT_MS, false));
      return { connected: await Promise.race([call.peer?.connected.then(() => true, () => false), late]) };
    }
    if (request.method === "POST" && action === "start") {
      call.start();
      return { started: call.mode === "live" };
    }
    throw Object.assign(new Error("Not found"), { status: 404 });
  }

  const server = createServer(async (request, response) => {
    let status = 200;
    let body;
    try {
      body = await route(request);
    } catch (error) {
      status = error.status ?? 500;
      body = { error: error.message };
      if (status >= 500) log("error", "Request failed", { path: request.url, error: error.message });
    }
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });

  server.endAllCalls = () => Promise.all([...calls.values()].map((call) => call.end("service-stopping")));
  return server;
}
