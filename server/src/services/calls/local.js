import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { env } from "../../config/env.js";
import { logger } from "../../lib/logger.js";

/**
 * Runs the media service beside this server when no other one is set up. It is a
 * process of its own, so a fault in the sound code cannot take the inbox down.
 * It checks itself first; until everything works, calls count as not set up.
 */

const PROGRAM = fileURLToPath(new URL("../../../media/src/main.js", import.meta.url));
const RESTART_MS = 30_000;
const STOP_MS = 6_000;
// What a child needs from us; never the database address or our other secrets.
const PASSED_ON = ["PATH", "HOME", "NODE_ENV", "TMPDIR", "MAX_CALLS", "MAX_CALL_SECONDS", "GEMINI_LIVE_VOICE", "GEMINI_LIVE_URL"];

let child = null;
let stopping = false;

export function startLocalMedia() {
  if (stopping || child || env.calls.mediaUrl || !/\bgoogleapis\.com\b/.test(env.ai.baseUrl) || !env.ai.apiKey) return;
  const secret = randomBytes(32).toString("hex");
  const current = fork(PROGRAM, [], {
    env: {
      ...Object.fromEntries(PASSED_ON.filter((name) => process.env[name]).map((name) => [name, process.env[name]])),
      HOST: "127.0.0.1",
      PORT: "0",
      CALLS_MEDIA_SECRET: secret,
      API_URL: `http://127.0.0.1:${env.port}`,
      GEMINI_API_KEY: env.ai.apiKey,
      ...(env.calls.model ? { GEMINI_LIVE_MODEL: env.calls.model } : {}),
    },
  });
  child = current;
  current.on("error", (error) => logger.error("The call service failed", { error: error.message }));
  current.on("message", ({ port, checks }) => {
    const ready = checks.udp === "ok" && checks.speech === "ok";
    logger[ready ? "info" : "error"](ready ? "Voice calls are ready" : "Voice calls cannot work here", checks);
    if (ready) Object.assign(env.calls, { mediaUrl: `http://127.0.0.1:${port}`, mediaSecret: secret });
    else current.kill();
    current.unusable = !ready;
  });
  current.on("exit", (code) => {
    child = null;
    Object.assign(env.calls, { mediaUrl: "", mediaSecret: "" });
    // Failing its checks once is not going to change until the next deploy.
    if (stopping || current.unusable) return;
    logger.error("The call service stopped; starting it again", { code });
    setTimeout(startLocalMedia, RESTART_MS).unref();
  });
}

/** Ends the calls in progress and waits until they are written down. */
export async function stopLocalMedia() {
  stopping = true;
  if (!child) return;
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, STOP_MS))]);
}
