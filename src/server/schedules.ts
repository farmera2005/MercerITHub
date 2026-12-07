import { config } from "./config";
import type { QueueName } from "./queue";

export interface Schedule {
  id: string;
  queue: QueueName;
  job: string;
  /** Cron in the business time zone (or, with `every`, how the Jobs page describes it). */
  cron: string;
  /** Instead of cron: every so many milliseconds (read when the worker starts). */
  every?: () => number;
  description: string;
}

/** Recurring jobs (BullMQ job schedulers, registered by the worker on every start). */
export const schedules: Schedule[] = [
  {
    id: "sla-sweep",
    queue: "tickets",
    job: "slaSweep",
    cron: "* * * * *",
    description: "SLA warnings and breaches",
  },
  {
    id: "auto-close",
    queue: "tickets",
    job: "autoClose",
    cron: "*/15 * * * *",
    description: "Close resolved tickets after 3 business days without a reply",
  },
  {
    id: "refresh-holidays",
    queue: "tickets",
    job: "refreshHolidays",
    cron: "10 0 * * *",
    description: "Fill in next year's dates for repeating holidays",
  },
  {
    id: "email-poll",
    queue: "email",
    job: "poll",
    cron: "every minute",
    every: () => config().EMAIL_POLL_SECONDS * 1000,
    description: "Read new mail in the help desk mailbox (when email is on)",
  },
  {
    // Every minute; the job itself waits for the interval set in Admin → NinjaOne, so changing it
    // needs no worker restart.
    id: "ninjaone-pull",
    queue: "imports",
    job: "ninjaonePull",
    cron: "* * * * *",
    description: "Pull new and changed NinjaOne tickets (when keep pulling is on, at its interval)",
  },
  {
    id: "review-reminders",
    queue: "maintenance",
    job: "reviewReminders",
    cron: "40 7 * * *",
    description: "Remind page owners of pages due for review (at most weekly each)",
  },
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
    id: "purge-recycle-bin",
    queue: "maintenance",
    job: "purgeRecycleBin",
    cron: "45 3 * * *",
    description: "Permanently delete docs and tickets in the recycle bin for more than 30 days",
  },
  {
    id: "purge-expired-exports",
    queue: "maintenance",
    job: "purgeExpiredExports",
    cron: "0 4 * * *",
    description: "Remove export downloads older than 7 days",
  },
  {
    id: "purge-deleted-files",
    queue: "maintenance",
    job: "purgeDeletedFiles",
    cron: "15 4 * * *",
    description: "Remove files of attachments deleted more than 30 days ago",
  },
  {
    id: "verify-permissions",
    queue: "maintenance",
    job: "verifyPermissions",
    cron: "30 3 * * *",
    description: "Check stored docs permissions against a full recompute",
  },
  {
    id: "ai-reindex",
    queue: "ai",
    job: "reindexAll",
    cron: "20 4 * * *",
    description: "Re-index the docs for AI (catches renames and moves; only changed text is re-embedded)",
  },
  {
    id: "ai-digest",
    queue: "ai",
    job: "digest",
    cron: "35 7 * * 1",
    description: "Weekly docs digest to Knowledge Managers (Monday morning, when AI is on)",
  },
];

export const SCHEDULE_TIMEZONE = process.env.BUSINESS_TIMEZONE ?? "America/New_York";
