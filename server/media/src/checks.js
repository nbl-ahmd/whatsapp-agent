import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { openGeminiLive } from "./gemini-live.js";

/** Can a call work from this machine? Sound needs UDP to leave it, and a speech model. */

const STUN_SERVERS = [["stun.l.google.com", 19_302], ["stun.cloudflare.com", 3478]];

function answersOverUdp([host, port]) {
  return new Promise((resolve, reject) => {
    const socket = createSocket("udp4");
    const done = (settle, value) => {
      clearTimeout(timer);
      socket.close();
      settle(value);
    };
    const timer = setTimeout(() => done(reject, new Error("no answer")), 5_000);
    socket.once("message", () => done(resolve, true));
    socket.once("error", (error) => done(reject, error));
    // A STUN question: "from which address do you see me?"
    socket.send(Buffer.concat([Buffer.from("000100002112a442", "hex"), randomBytes(12)]), port, host, (error) => error && done(reject, error));
  });
}

const outcome = (promise) => promise.then(() => "ok", (error) => error.message || "failed");

// With every setting a call can use, so a refused one shows here and not in a call.
const SPEECH = { language: "ml-IN", languages: ["ml-IN", "en-IN"], vocabulary: ["Relura"] };

async function tryModel(gemini) {
  let level = null;
  const speech = await outcome(
    openGeminiLive({ ...gemini, speech: SPEECH, instructions: "Say nothing.", tools: [], on: {} }).then((session) => {
      level = session.level;
      session.close();
    }),
  );
  return { speech, leftOut: ["nothing", "voice language", "all tuning"][level] ?? null };
}

/** Names of the models this key can hold a spoken conversation with. */
async function liveModels({ url, apiKey }) {
  try {
    const response = await fetch(`https://${new URL(url).host}/v1beta/models?pageSize=1000`, {
      headers: { "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(8_000),
    });
    const { models = [] } = await response.json();
    return models
      .filter((model) => model.supportedGenerationMethods?.includes("bidiGenerateContent"))
      .map((model) => model.name.replace(/^models\//, ""));
  } catch {
    return [];
  }
}

export async function checkCalls(gemini) {
  const [udp, { speech, leftOut }] = await Promise.all([
    outcome(Promise.any(STUN_SERVERS.map(answersOverUdp)).catch(() => Promise.reject(new Error("blocked")))),
    tryModel(gemini),
  ]);
  // Not picked by itself: another model can cost more and speak worse.
  const others = speech === "ok" ? {} : { others: await liveModels(gemini) };
  return { udp, speech, leftOut, model: gemini.model, ...others };
}
