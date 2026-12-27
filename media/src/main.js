import { createMediaServer } from "./server.js";

for (const file of [".env", "media/.env"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    // Optional; a host sets the variables itself.
  }
}

const { env } = process;
const server = createMediaServer({
  secret: env.CALLS_MEDIA_SECRET,
  apiUrl: env.API_URL,
  gemini: {
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_LIVE_MODEL || "gemini-live-1",
    voice: env.GEMINI_LIVE_VOICE || undefined,
    url:
      env.GEMINI_LIVE_URL ||
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
  },
  maxCalls: Number(env.MAX_CALLS || 10),
  maxCallSeconds: Number(env.MAX_CALL_SECONDS || 600),
});

const port = Number(env.PORT || 4100);
server.listen(port, env.HOST || "127.0.0.1", () => console.log(JSON.stringify({ level: "info", message: "Media service listening", port })));

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, async () => {
    server.close();
    await Promise.race([server.endAllCalls(), new Promise((resolve) => setTimeout(resolve, 5_000))]);
    process.exit(0);
  });
}
