import { isUniqueConstraintError, prisma } from "../db/prisma.js";
import { logger } from "./logger.js";
import { QUEUE_TOPIC } from "./constants.js";
import { reportError } from "./errorReporter.js";

/**
 * Queue abstraction over durable Postgres rows, so work survives a restart and
 * the free-tier instance going to sleep. No Redis is needed.
 *
 * Driver contract:
 *   enqueue(topic, payload, { dedupeKey, runAt }) -> Promise<void>
 *   subscribe(listener)                    -> void  // listener throws to retry
 *   start() / stop()
 */

const MAX_ATTEMPTS = 3;
const CONCURRENCY = 3;
const POLL_MS = 5_000;
const LOCK_TIMEOUT_MS = 5 * 60_000;
const KEEP_DONE_MS = 14 * 24 * 60 * 60_000;

/** A driver only claims its own topics, so it never completes work it cannot do. */
export function createPostgresDriver({ topics = Object.values(QUEUE_TOPIC) } = {}) {
  let listener = null;
  let timer = null;
  let running = 0;

  // SKIP LOCKED lets several instances share the table without double claiming.
  async function claim() {
    const stale = new Date(Date.now() - LOCK_TIMEOUT_MS);
    const now = new Date();
    const rows = await prisma.$queryRaw`
      UPDATE "Job" SET "status" = 'running', "lockedAt" = ${now}::timestamp,
        "attempts" = "attempts" + 1, "updatedAt" = ${now}::timestamp
      WHERE "id" = (
        SELECT "id" FROM "Job"
        WHERE (("status" = 'pending' AND "runAt" <= ${now}::timestamp)
            OR ("status" = 'running' AND "lockedAt" < ${stale}::timestamp))
          AND "topic" = ANY(${topics}::text[])
        ORDER BY "runAt"
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING "id", "topic", "payload", "attempts"
    `;
    return rows[0] ?? null;
  }

  async function run(job) {
    try {
      await listener(job);
      await prisma.job.updateMany({ where: { id: job.id }, data: { status: "done", error: null } });
    } catch (error) {
      await prisma.job.updateMany({
        where: { id: job.id },
        data: {
          status: job.attempts >= MAX_ATTEMPTS ? "failed" : "pending",
          runAt: new Date(Date.now() + job.attempts * 10_000),
          error: String(error?.message ?? error).slice(0, 500),
        },
      });
    }
  }

  async function drain() {
    if (!listener || running >= CONCURRENCY) return;
    running += 1;
    try {
      for (let job = await claim(); job; job = await claim()) await run(job);
    } catch (error) {
      logger.error("Queue drain failed", { error: error?.message });
    } finally {
      running -= 1;
    }
  }

  return {
    async enqueue(topic, payload, { dedupeKey = null, runAt } = {}) {
      try {
        await prisma.job.create({
          data: { topic, payload, dedupeKey, runAt, organizationId: payload?.organizationId ?? null },
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        return;
      }
      if (timer) setImmediate(drain);
    },
    subscribe(next) {
      listener = next;
    },
    start() {
      if (timer) return;
      timer = setInterval(drain, POLL_MS);
      timer.unref();
      setImmediate(drain);
      prisma.job
        .deleteMany({ where: { status: "done", updatedAt: { lt: new Date(Date.now() - KEEP_DONE_MS) } } })
        .catch((error) => logger.warn("Queue cleanup failed", { error: error.message }));
    },
    stop() {
      clearInterval(timer);
      timer = null;
    },
    drain,
  };
}

class QueueService {
  constructor(driver) {
    this.driver = driver;
    this.handlers = new Map();
    this.driver.subscribe((job) => this.dispatch(job));
  }

  /** Register the handler for a topic. One handler per topic. */
  register(topic, handler) {
    this.handlers.set(topic, handler);
    return this;
  }

  async enqueue(topic, payload, options) {
    await this.driver.enqueue(topic, payload, options);
  }

  start() {
    this.driver.start?.();
  }

  async dispatch(job) {
    const handler = this.handlers.get(job.topic);
    if (!handler) {
      logger.warn("No queue handler registered", { topic: job.topic });
      return;
    }
    try {
      await handler(job.payload);
    } catch (error) {
      logger.error("Queue handler failed", {
        topic: job.topic,
        error: error?.message,
      });
      void reportError({ error, path: `queue:${job.topic}` });
      throw error; // the driver schedules the retry
    }
  }
}

export const queue = new QueueService(createPostgresDriver());

export { QueueService };
