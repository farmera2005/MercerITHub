import type { Job } from "bullmq";
import type { JobName, QueueName } from "@/server/queue";
import { purgeAuditEvents } from "./jobs/maintenance";
import { entraUsers } from "./jobs/sync";

type Processor = (job: Job) => Promise<unknown>;

/**
 * Job processors by queue and job name. A queue only gets a Worker when it has at least one
 * processor; jobs without a processor fail as unrecoverable. Processors are added as each
 * Phase 1 section lands (scan in §7.8, imports in §7.11, exports in §7.10, sync in §7.3).
 */
export const processors: { [Q in QueueName]?: { [J in JobName<Q>]?: Processor } } = {
  maintenance: {
    purgeAuditEvents: () => purgeAuditEvents(),
  },
  sync: {
    entraUsers: () => entraUsers(),
  },
};

export interface Schedule {
  id: string;
  queue: QueueName;
  job: string;
  /** Cron in the business time zone. */
  cron: string;
}

/** Recurring jobs (registered with BullMQ job schedulers; idempotent on every start). */
export const schedules: Schedule[] = [
  { id: "purge-audit-events", queue: "maintenance", job: "purgeAuditEvents", cron: "15 3 * * *" },
  // Before the 01:30-02:30 backups, so the dump has the fresh directory.
  { id: "entra-sync", queue: "sync", job: "entraUsers", cron: "45 0 * * *" },
];

export const SCHEDULE_TIMEZONE = process.env.BUSINESS_TIMEZONE ?? "America/New_York";
