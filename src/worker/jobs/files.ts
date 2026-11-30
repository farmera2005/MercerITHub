import type { Job } from "bullmq";
import { pendingScans, scanAttachment } from "@/features/docs/service/attachments";
import { enqueue } from "@/server/queue";

export async function scan(job: Job<{ attachmentId: string }>) {
  const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  return scanAttachment(job.data.attachmentId, { finalAttempt });
}

/** Uploads whose scan job was lost (Redis down at upload time) get queued again. */
export async function rescanPending() {
  const ids = await pendingScans(new Date(Date.now() - 5 * 60_000));
  for (const attachmentId of ids) await enqueue("files", "scan", { attachmentId });
  return { requeued: ids.length };
}
