import "dotenv/config"; // dev convenience; containers get real env vars
import { writeFile } from "node:fs/promises";
import { UnrecoverableError, Worker } from "bullmq";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import {
  closeQueues,
  createRedis,
  getQueue,
  queues,
  redis,
  WORKER_HEARTBEAT_KEY,
  type QueueName,
} from "@/server/queue";
import { processors, SCHEDULE_TIMEZONE, schedules } from "./registry";

const HEARTBEAT_FILE = process.env.WORKER_HEARTBEAT_FILE ?? "/tmp/ithub-worker-heartbeat";

async function main() {
  const workers: Worker[] = [];

  for (const queue of Object.keys(queues) as QueueName[]) {
    const byName = processors[queue] as Record<string, ((job: unknown) => Promise<unknown>) | undefined> | undefined;
    if (!byName || Object.keys(byName).length === 0) continue;
    const worker = new Worker(
      queue,
      async (job) => {
        const fn = byName[job.name];
        if (!fn) throw new UnrecoverableError(`No processor for ${queue}/${job.name}`);
        const started = Date.now();
        logger.info({ queue, job: job.name, jobId: job.id, attempt: job.attemptsMade + 1 }, "job started");
        const result = await fn(job);
        logger.info({ queue, job: job.name, jobId: job.id, ms: Date.now() - started }, "job completed");
        return result;
      },
      { connection: createRedis({ forWorker: true }), concurrency: queue === "files" ? 4 : 1 },
    );
    worker.on("failed", (job, err) =>
      logger.error({ queue, job: job?.name, jobId: job?.id, attempts: job?.attemptsMade, err }, "job failed"),
    );
    worker.on("error", (err) => logger.error({ queue, err }, "worker error"));
    workers.push(worker);
  }

  const repeatOf = (s: (typeof schedules)[number]) =>
    s.every ? { every: s.every() } : { pattern: s.cron, tz: SCHEDULE_TIMEZONE };
  for (const s of schedules) {
    await getQueue(s.queue).upsertJobScheduler(s.id, repeatOf(s), { name: s.job, data: {} });
  }
  // Every 15 s, put back any schedule that went missing (Redis restarted without its data, or was
  // flushed, as the e2e setup does after the worker starts), without touching the ones that are
  // there (re-adding them would move their next run).
  const ensureSchedules = async () => {
    for (const s of schedules) {
      try {
        const q = getQueue(s.queue);
        if (!(await q.getJobScheduler(s.id))) {
          await q.upsertJobScheduler(s.id, repeatOf(s), { name: s.job, data: {} });
          logger.warn({ schedule: s.id }, "schedule was missing; added it again");
        }
      } catch (err) {
        logger.warn({ err, schedule: s.id }, "couldn't check a schedule");
      }
    }
  };
  const scheduleCheck = setInterval(ensureSchedules, 15_000);

  const beat = async () => {
    const now = new Date().toISOString();
    try {
      await redis().set(WORKER_HEARTBEAT_KEY, now, "EX", 90);
      await writeFile(HEARTBEAT_FILE, now);
    } catch (err) {
      logger.warn({ err }, "heartbeat failed");
    }
  };
  await beat();
  const heartbeat = setInterval(beat, 15_000);

  logger.info({ queues: workers.map((w) => w.name), schedules: schedules.map((s) => s.id) }, "worker started");

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, "worker shutting down");
    clearInterval(heartbeat);
    clearInterval(scheduleCheck);
    await Promise.allSettled(workers.map((w) => w.close()));
    await closeQueues();
    await db.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.fatal({ err }, "worker failed to start");
  process.exit(1);
});
