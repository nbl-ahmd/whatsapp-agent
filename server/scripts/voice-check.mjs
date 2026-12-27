/**
 * Hear the voices before customers do. Asks for a Google AI key without showing
 * or storing it, tries the backup voice, and saves samples to listen to.
 *
 *   node server/scripts/voice-check.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readAloud, saidTheSame } from "../src/services/ai/live-speech.js";
import { requestSpeech } from "../src/services/ai/speech.js";

const FOLDER = join(homedir(), "Downloads", "voice-samples");
const MALAYALAM = "ഹലോ, ഇങ്ങക്ക് എന്താ വേണ്ടേ? ഹെയർകട്ടിന് മുന്നൂറ് രൂപയാ, ഇങ്ങള് നാളെ വന്നോളീ.";
const LINES = [MALAYALAM, "നാളെ രാവിലെ പത്ത് മണിക്ക് ഞമ്മള് തുറക്കും.", "Yes, we are open until 5 pm tomorrow."];

function askSecret(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    process.stdin.setRawMode?.(true);
    process.stdin.setEncoding("utf8");
    let typed = "";
    const listen = (chunk) => {
      for (const key of chunk) {
        if (key === "\u0003") process.exit(1);
        if (key === "\r" || key === "\n") {
          process.stdin.off("data", listen);
          process.stdin.setRawMode?.(false);
          process.stdin.pause();
          process.stdout.write("\n");
          // Drop what terminals add around a paste, and quotes or spaces copied along.
          // eslint-disable-next-line no-control-regex
          resolve(typed.replace(/\u001b\[\d+~/g, "").replace(/["'\s]/g, ""));
          return;
        }
        typed = key === "\u007f" ? typed.slice(0, -1) : typed + key;
      }
    };
    process.stdin.on("data", listen);
  });
}

function wav(pcm) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(24_000, 24);
  head.writeUInt32LE(48_000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

const apiKey = await askSecret("Paste the Google AI key (it stays hidden), then press Return: ");
// Says enough to spot a bad paste without showing any of the key.
console.log(`Received ${apiKey.length} characters.`);
if (!/^(AIza|AQ\.)[\w.-]+$/.test(apiKey)) {
  console.log("That does not look like a Google AI key, which starts with AIza or AQ. Trying it anyway.");
}
const check = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {
  headers: { "x-goog-api-key": apiKey },
  signal: AbortSignal.timeout(15_000),
}).catch((error) => ({ ok: false, status: error.message }));
if (!check.ok) {
  const reason = (await check.json?.().catch(() => null))?.error?.message;
  console.log(`Google did not accept the key (${check.status}): ${reason ?? "no reason given"}`);
  process.exit(1);
}
console.log("Google accepted the key.");
mkdirSync(FOLDER, { recursive: true });

async function sample(name, make) {
  const started = Date.now();
  try {
    writeFileSync(join(FOLDER, `${name}.wav`), wav(await make()));
    console.log(`  saved ${name}.wav (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  } catch (error) {
    console.log(`  ${name}: ${error.message}`);
  }
}

console.log("\nBackup voice (gemini-4-live):");
for (const [index, text] of LINES.entries()) {
  await sample(`backup-${index + 1}`, () =>
    readAloud({
      text,
      apiKey,
      model: "gemini-4-live",
      voice: "Kore",
      timeoutMs: 20_000,
      onHeard: (heard) => {
        console.log(`  text:  ${text}\n  heard: ${heard}\n  words match: ${saidTheSame(text, heard) ? "yes" : "NO"}`);
      },
    }),
  );
}

console.log("\nMain voice, Malayalam:");
const speak = (voice) =>
  requestSpeech({ text: MALAYALAM, config: { apiKey }, model: "gemini-3.8-flash-tts", voice, timeoutMs: 30_000 });
await sample("main-Kore", () => speak("Kore"));

const response = await fetch(
  "https://generativelanguage.googleapis.com/v1beta/voices?language_code=ml-IN&page_size=100",
  { headers: { "x-goog-api-key": apiKey }, signal: AbortSignal.timeout(15_000) },
);
const { voices = [] } = await response.json().catch(() => ({}));
console.log(`\nMalayalam voices Google offers: ${voices.length}${response.ok ? "" : ` (request failed: ${response.status})`}`);
const chatty = voices.filter((voice) => voice.contexts?.includes("Conversational"));
for (const voice of (chatty.length ? chatty : voices).slice(0, 4)) {
  console.log(`  ${voice.id} | ${voice.display_name} | ${voice.gender ?? ""} | ${voice.description ?? ""}`);
  await sample(`main-${String(voice.display_name ?? voice.id).replace(/[^\w-]+/g, "_")}`, () => speak(voice.id));
}
console.log(`\nListen to them in ${FOLDER}`);
