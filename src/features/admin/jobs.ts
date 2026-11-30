import "server-only";
import { z } from "zod";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { NotFoundError } from "@/server/errors";
import { afterCommit, mutate } from "@/server/mutate";
import { getQueue, queues, type QueueName } from "@/server/queue";
import { schedules } from "@/server/schedules";

const QUEUE_NAMES = Object.keys(queues) as [QueueName, ...QueueName[]];

export const JobRef = z.object({ queue: z.enum(QUEUE_NAMES), jobId: z.string().min(1).max(100) });
export const RunScheduleInput = z.object({ scheduleId: z.string().min(1).max(100) });

export async function queueOverview() {
  return Promise.all(
    QUEUE_NAMES.map(async (name) => {
      const q = getQueue(name);
      const [counts, failed, completed] = await Promise.all([
        q.getJobCounts("waiting", "active", "delayed", "completed", "failed"),
        q.getFailed(0, 24),
        q.getCompleted(0, 0),
      ]);
      return {
        name,
        description: queues[name].description,
        counts,
        lastCompletedAt: completed[0]?.finishedOn ? new Date(completed[0].finishedOn) : null,
        failed: failed.map((j) => ({
          id: j.id!,
          name: j.name,
          failedReason: j.failedReason?.slice(0, 500) ?? "",
          attempts: j.attemptsMade,
          failedAt: j.finishedOn ? new Date(j.finishedOn) : null,
        })),
      };
    }),
  );
}

export async function scheduleOverview() {
  return Promise.all(
    schedules.map(async (s) => {
      const scheduler = await getQueue(s.queue).getJobScheduler(s.id);
      return { ...s, nextRunAt: scheduler?.next ? new Date(scheduler.next) : null };
    }),
  );
}

export async function retryJob(actor: Actor, ref: z.output<typeof JobRef>) {
  const job = await getQueue(ref.queue).getJob(ref.jobId);
  if (!job) throw new NotFoundError("Job not found (it may have been removed).");
  await mutate(actor, async (tx) => {
    await audit(tx, {
      action: "job.retry",
      entityType: "job",
      entityId: `${ref.queue}:${ref.jobId}`,
      summary: job.name,
    });
    afterCommit(() => job.retry("failed"));
  });
}

export async function removeJob(actor: Actor, ref: z.output<typeof JobRef>) {
  const job = await getQueue(ref.queue).getJob(ref.jobId);
  if (!job) throw new NotFoundError("Job not found (it may have been removed).");
  await mutate(actor, async (tx) => {
    await audit(tx, {
      action: "job.remove",
      entityType: "job",
      entityId: `${ref.queue}:${ref.jobId}`,
      summary: job.name,
    });
    afterCommit(() => job.remove());
  });
}

export async function runScheduleNow(actor: Actor, input: z.output<typeof RunScheduleInput>) {
  const s = schedules.find((x) => x.id === input.scheduleId);
  if (!s) throw new NotFoundError("Unknown scheduled job.");
  await mutate(actor, async (tx) => {
    await audit(tx, { action: "job.run_now", entityType: "job", entityId: s.id });
    afterCommit(() => getQueue(s.queue).add(s.job, {}));
  });
}
