import type { Job } from "bullmq";
import { runExportJob } from "@/features/docs/export/jobs";

export async function render(job: Job<{ exportId: string }>) {
  const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  return runExportJob(job.data.exportId, { finalAttempt });
}
