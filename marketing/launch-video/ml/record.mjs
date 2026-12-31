/**
 * Records the Malayalam narration with the same voice and tone the product uses.
 * Asks for the Google AI key without showing or storing it. Takes already on disk are kept.
 *   node marketing/launch-video/ml/record.mjs [take numbers to redo]
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { requestSpeech } from "../../../server/src/services/ai/speech.js";

const here = dirname(fileURLToPath(import.meta.url)), folder = join(here, "../audio/ml");
const { takes } = JSON.parse(readFileSync(join(here, "script.json")));
const redo = process.argv.slice(2).map(Number);
const todo = takes.map((_, i) => i + 1).filter((n) => redo.includes(n) || !existsSync(join(folder, `take-${n}.pcm`)));
if (!todo.length) { console.log("All takes are already recorded."); process.exit(0); }

const apiKey = await new Promise((resolve) => {
  process.stdout.write("Paste the Google AI key (it stays hidden), then press Return: ");
  process.stdin.setRawMode?.(true); process.stdin.setEncoding("utf8"); let typed = "";
  process.stdin.on("data", (chunk) => { for (const key of chunk) {
    if (key === "\u0003") process.exit(1);
    if (key === "\r" || key === "\n") { process.stdin.setRawMode?.(false); process.stdin.pause(); process.stdout.write("\n"); return resolve(typed.replace(/\u001b\[\d+~/g, "").replace(/["'\s]/g, "")); }
    typed = key === "\u007f" ? typed.slice(0, -1) : typed + key;
  } });
});
console.log(`Received ${apiKey.length} characters. Recording ${todo.length} takes, about ${todo.length * 25} seconds.`);
mkdirSync(folder, { recursive: true });
let failed = 0;
for (const [i, n] of todo.entries()) {
  if (i) await new Promise((r) => setTimeout(r, 21_000)); // the free allowance is three a minute
  const text = takes[n - 1].map((line) => line.say.map(([words]) => words).join(" ")).join("\n\n");
  for (let attempt = 1; ; attempt += 1) {
    try {
      writeFileSync(join(folder, `take-${n}.pcm`), await requestSpeech({ text, config: { apiKey }, model: "gemini-3.8-flash-tts", timeoutMs: 90_000 }));
      console.log(`  take ${n} saved`); break;
    } catch (error) {
      const status = error.details?.status; console.log(`  take ${n}: ${error.message}`);
      if (attempt === 3 || (status >= 400 && status < 500)) { failed += 1; break; }
      await new Promise((r) => setTimeout(r, 21_000));
    }
  }
  if (failed) break;
}
console.log(failed ? "RECORDING STOPPED. Run it again to continue; finished takes are kept." : "RECORDING DONE. You can go back to the chat.");
