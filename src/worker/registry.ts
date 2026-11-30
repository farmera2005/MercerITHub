import type { Job } from "bullmq";
import type { JobName, QueueName } from "@/server/queue";
import { purgeAuditEvents, purgeRecycleBin, verifyPermissions } from "./jobs/maintenance";
import { entraUsers } from "./jobs/sync";
import { rescanPending, scan } from "./jobs/files";

export { schedules, SCHEDULE_TIMEZONE, type Schedule } from "@/server/schedules";

type Processor = (job: Job) => Promise<unknown>;

/**
 * Job processors by queue and job name. A queue only gets a Worker when it has at least one
 * processor; jobs without a processor fail as unrecoverable. Processors are added as each
 * Phase 1 section lands (scan in §7.8, imports in §7.11, exports in §7.10).
 */
export const processors: { [Q in QueueName]?: { [J in JobName<Q>]?: Processor } } = {
  maintenance: {
    purgeAuditEvents: () => purgeAuditEvents(),
    verifyPermissions: () => verifyPermissions(),
    purgeRecycleBin: () => purgeRecycleBin(),
  },
  sync: {
    entraUsers: () => entraUsers(),
  },
  files: {
    scan: (job) => scan(job as never),
    rescanPending: () => rescanPending(),
  },
};
