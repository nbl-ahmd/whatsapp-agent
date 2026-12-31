import { checkCalls } from "./checks.js";
import { createMediaServer } from "./server.js";

// Started by the API beside itself, which passes in everything there is to know.
const beside = Boolean(process.send);
if (!beside) {
  for (const file of [".env", "media/.env"]) {
    try {
      process.loadEnvFile(file);
    } catch {
      // Optional; a host sets the variables itself.
    }
  }
}

const { env } = process;
const gemini = {
  apiKey: env.GEMINI_API_KEY,
  model: env.GEMINI_LIVE_MODEL || "gemini-live-1",
  voice: env.GEMINI_LIVE_VOICE || undefined,
  url:
    env.GEMINI_LIVE_URL ||
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
};
const server = createMediaServer({
  secret: env.CALLS_MEDIA_SECRET,
  apiUrl: env.API_URL,
  gemini,
  maxCalls: Number(env.MAX_CALLS || 10),
  maxCallSeconds: Number(env.MAX_CALL_SECONDS || 600),
});

server.listen(Number(env.PORT || 4100), env.HOST || "127.0.0.1", async () => {
  const { port } = server.address();
  const checks = await checkCalls(gemini);
  console.log(JSON.stringify({ level: "info", message: "Media service listening", port, ...checks }));
  if (beside) process.send({ port, checks });
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  await Promise.race([server.endAllCalls(), new Promise((resolve) => setTimeout(resolve, 5_000))]);
  process.exit(0);
}
for (const signal of ["SIGTERM", "SIGINT", ...(beside ? ["disconnect"] : [])]) process.once(signal, stop);
