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
 *   subscribe(listener, onFailed)          -> void  // listener throws to retry
 *   start() / stop({ timeoutMs })          // stop lets running jobs finish
 */

const MAX_ATTEMPTS = 3;
const CONCURRENCY = 3;
const POLL_MS = 5_000;
const LOCK_TIMEOUT_MS = 5 * 60_000;
const KEEP_DONE_MS = 14 * 24 * 60 * 60_000;

/** A driver only claims its own topics, so it never completes work it cannot do. */
export function createPostgresDriver({ topics = Object.values(QUEUE_TOPIC) } = {}) {
  let listener = null;
  let onFailed = null;
  let timer = null;
  let running = 0;
  let stopping = false;
  const active = new Set(); // ids of the jobs in this process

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
            OR ("status" = 'running' AND "lockedAt" < ${stale}::timestamp AND "attempts" < ${MAX_ATTEMPTS}))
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
    active.add(job.id);
    try {
      await listener(job);
      await prisma.job.updateMany({ where: { id: job.id }, data: { status: "done", error: null } });
    } catch (error) {
      const failed = job.attempts >= MAX_ATTEMPTS;
      await prisma.job.updateMany({
        where: { id: job.id },
        data: {
          status: failed ? "failed" : "pending",
          runAt: new Date(Date.now() + job.attempts * 10_000),
          error: String(error?.message ?? error).slice(0, 500),
        },
      });
      if (failed) await onFailed?.(job, error);
    } finally {
      active.delete(job.id);
    }
  }

  /** A job that takes the process down with it never reaches run()'s catch. */
  async function failAbandoned() {
    const stale = new Date(Date.now() - LOCK_TIMEOUT_MS);
    const jobs = await prisma.job.findMany({
      where: {
        status: "running",
        lockedAt: { lt: stale },
        attempts: { gte: MAX_ATTEMPTS },
        topic: { in: topics },
      },
      take: 20,
    });
    for (const job of jobs) {
      const error = new Error("Stopped part way through too many times");
      const { count } = await prisma.job.updateMany({
        where: { id: job.id, status: "running", lockedAt: job.lockedAt },
        data: { status: "failed", error: error.message },
      });
      if (count) await onFailed?.(job, error);
    }
  }

  async function drain() {
    if (!listener || stopping || running >= CONCURRENCY) return;
    running += 1;
    try {
      await failAbandoned();
      while (!stopping) {
        const job = await claim();
        if (!job) break;
        await run(job);
      }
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
    subscribe(next, failed = null) {
      listener = next;
      onFailed = failed;
    },
    start() {
      if (timer) return;
      stopping = false;
      timer = setInterval(drain, POLL_MS);
      timer.unref();
      setImmediate(drain);
      prisma.job
        .deleteMany({ where: { status: "done", updatedAt: { lt: new Date(Date.now() - KEEP_DONE_MS) } } })
        .catch((error) => logger.warn("Queue cleanup failed", { error: error.message }));
    },
    /**
     * Take no new jobs and let the running ones finish. Anything still going at
     * the deadline goes back in the queue, so the next process starts it at once
     * instead of waiting for the lock to expire.
     */
    async stop({ timeoutMs = 0 } = {}) {
      stopping = true;
      clearInterval(timer);
      timer = null;
      const deadline = Date.now() + timeoutMs;
      while (running && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
      if (!active.size) return { released: 0 };
      const { count } = await prisma.job.updateMany({
        where: { id: { in: [...active] }, status: "running" },
        data: { status: "pending", runAt: new Date(), attempts: { decrement: 1 } },
      });
      return { released: count };
    },
    drain,
  };
}

class QueueService {
  constructor(driver) {
    this.driver = driver;
    this.handlers = new Map();
    this.failureHandlers = new Map();
    this.driver.subscribe(
      (job) => this.dispatch(job),
      (job, error) => this.gaveUp(job, error),
    );
  }

  /**
   * Register the handler for a topic. One handler per topic. `onFailed` runs once,
   * after the last retry.
   */
  register(topic, handler, { onFailed } = {}) {
    this.handlers.set(topic, handler);
    if (onFailed) this.failureHandlers.set(topic, onFailed);
    return this;
  }

  async gaveUp(job, error) {
    logger.error("Queue job failed for good", { topic: job.topic, jobId: job.id, error: error?.message });
    try {
      await this.failureHandlers.get(job.topic)?.(job.payload, error);
    } catch (failure) {
      logger.error("Queue failure handler failed", { topic: job.topic, error: failure?.message });
    }
  }

  async enqueue(topic, payload, options) {
    await this.driver.enqueue(topic, payload, options);
  }

  start() {
    this.driver.start?.();
  }

  async stop(options) {
    return this.driver.stop?.(options);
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
