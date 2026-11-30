import type { QueueName } from "./queue";

export interface Schedule {
  id: string;
  queue: QueueName;
  job: string;
  /** Cron in the business time zone. */
  cron: string;
  description: string;
}

/** Recurring jobs (BullMQ job schedulers, registered by the worker on every start). */
export const schedules: Schedule[] = [
  {
    id: "rescan-pending-files",
    queue: "files",
    job: "rescanPending",
    cron: "*/10 * * * *",
    description: "Re-queue uploads still waiting for a virus scan",
  },
  // Before the 01:30-02:30 backups, so the dump has the fresh directory.
  { id: "entra-sync", queue: "sync", job: "entraUsers", cron: "45 0 * * *", description: "Entra ID directory sync" },
  {
    id: "purge-audit-events",
    queue: "maintenance",
    job: "purgeAuditEvents",
    cron: "15 3 * * *",
    description: "Delete audit events older than 1 year",
  },
  {
    id: "verify-permissions",
    queue: "maintenance",
    job: "verifyPermissions",
    cron: "30 3 * * *",
    description: "Check stored docs permissions against a full recompute",
  },
];

export const SCHEDULE_TIMEZONE = process.env.BUSINESS_TIMEZONE ?? "America/New_York";
