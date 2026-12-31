import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { reportError } from "./lib/errorReporter.js";
import { logger } from "./lib/logger.js";
import { queue } from "./lib/queue.js";
import { startLocalMedia, stopLocalMedia } from "./services/calls/index.js";
import { startWorkers } from "./services/workers/index.js";

const app = createApp();

if (env.isProduction && /localhost|127\.0\.0\.1/.test(env.frontendUrl)) {
  logger.warn(
    "FRONTEND_URL still points at localhost; set it to the deployed Vercel origin or browser requests will fail CORS",
    { frontendUrl: env.frontendUrl },
  );
}

// In-process background consumers (automations, AI, outbound). Swap the queue
// driver for Redis/BullMQ without changing this call site.
const workers = startWorkers();

const server = app.listen(env.port, env.host, () => {
  logger.info("API server listening", {
    host: env.host,
    port: env.port,
    environment: env.nodeEnv,
    workers,
  });
  startLocalMedia();
});

// Render sends SIGTERM on every deploy and kills the process 30 seconds later.
const FINISH_JOBS_MS = 20_000;
const FORCE_EXIT_MS = 27_000;
let closing = false;

async function shutdown(reason, exitCode = 0) {
  if (closing) return;
  closing = true;
  logger.info("Shutting down", { reason });
  setTimeout(() => process.exit(exitCode || 1), FORCE_EXIT_MS).unref();

  // First, because ending a call is reported to this server.
  await stopLocalMedia();
  const closed = new Promise((resolve) => server.close(resolve));
  try {
    const { released } = await queue.stop({ timeoutMs: FINISH_JOBS_MS });
    if (released) logger.warn("Returned unfinished jobs to the queue", { released });
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 3_000))]);
  } catch (error) {
    logger.error("Shutdown did not finish cleanly", { error: error?.message });
  }
  process.exit(exitCode);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// The process is in an unknown state, so report it, finish up and let the host restart us.
async function crashed(kind, error) {
  logger.error(kind, { error: error?.message ?? String(error), stack: error?.stack });
  await reportError({ error, path: `process:${kind}` });
  await shutdown(kind, 1);
}
process.on("uncaughtException", (error) => crashed("uncaughtException", error));
process.on("unhandledRejection", (error) => crashed("unhandledRejection", error));
