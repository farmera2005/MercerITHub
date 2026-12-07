import type { Job } from "bullmq";
import type { JobName, QueueName } from "@/server/queue";
import { purgeAuditEvents, purgeRecycleBin, verifyPermissions } from "./jobs/maintenance";
import { entraUsers } from "./jobs/sync";
import { purgeDeletedFiles } from "@/features/docs/service/attachments";
import { sendReviewReminders } from "@/features/docs/service/reminders";
import { purgeExpiredExports } from "@/features/docs/export/jobs";
import { runBookStackImportJob } from "@/features/integrations/bookstack/jobs";
import { pullNinjaOne, runNinjaOneImportJob } from "@/features/integrations/ninjaone/service";
import { render } from "./jobs/exports";
import { rescanPending, scan } from "./jobs/files";
import { sweepSlaClocks } from "@/features/tickets/service/sla";
import { autoCloseResolved } from "@/features/tickets/service/tickets";
import { refreshHolidayDates } from "@/features/tickets/service/config";
import { pollMailbox } from "@/features/tickets/email/intake";
import { sendQueuedEmail } from "@/features/tickets/email/outgoing";
import { embedPendingChunks, indexPage, reindexAll } from "@/features/ai/indexing";
import { onTicketCreated, onTicketResolved, onTicketSummary } from "@/features/ai/tickets";
import { sendDigest } from "@/features/ai/digest";
import { runEvaluation } from "@/features/ai/evaluation";
import { sendTestMessage } from "@/features/integrations/teams/send";
import { sendItReply, updateTicketCards } from "@/features/integrations/teams/ticket-cards";
import { sendApprovalCard } from "@/features/integrations/teams/approval-cards";
import { sendTeamsNotification } from "@/features/integrations/teams/notifications";
import type { TeamsNotification } from "@/features/integrations/teams/ticket-hooks";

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
    purgeExpiredExports: () => purgeExpiredExports(),
    purgeDeletedFiles: () => purgeDeletedFiles(),
    reviewReminders: () => sendReviewReminders(),
  },
  sync: {
    entraUsers: () => entraUsers(),
  },
  exports: {
    render: (job) => render(job as never),
  },
  imports: {
    bookstack: (job) => runBookStackImportJob((job.data as { importJobId: string }).importJobId),
    ninjaone: (job) => runNinjaOneImportJob((job.data as { importJobId: string }).importJobId),
    ninjaonePull: (job) => pullNinjaOne({ force: (job.data as { force?: boolean } | undefined)?.force }),
  },
  files: {
    scan: (job) => scan(job as never),
    rescanPending: () => rescanPending(),
  },
  tickets: {
    slaSweep: () => sweepSlaClocks(),
    autoClose: () => autoCloseResolved(),
    refreshHolidays: () => refreshHolidayDates(),
  },
  ai: {
    indexPage: async (job) => {
      const r = await indexPage((job.data as { pageId: string }).pageId);
      return { ...r, embedded: r.rewritten ? await embedPendingChunks() : 0 };
    },
    embedPending: () => embedPendingChunks(),
    reindexAll: () => reindexAll(),
    ticketCreated: (job) => onTicketCreated((job.data as { ticketId: string }).ticketId),
    ticketResolved: (job) => onTicketResolved((job.data as { ticketId: string }).ticketId),
    ticketSummary: (job) => onTicketSummary((job.data as { ticketId: string }).ticketId),
    digest: () => sendDigest(),
    evalRun: (job) => runEvaluation((job.data as { runId: string }).runId),
  },
  teams: {
    test: (job) => sendTestMessage((job.data as { userId: string }).userId),
    ticketCard: (job) => updateTicketCards((job.data as { ticketId: string }).ticketId),
    ticketReply: (job) => sendItReply((job.data as { commentId: string }).commentId),
    notify: (job) => sendTeamsNotification(job.data as TeamsNotification),
    approvalCard: (job) => {
      const d = job.data as { approvalId: string; userId: string };
      return sendApprovalCard(d.approvalId, d.userId);
    },
  },
  email: {
    poll: () => pollMailbox(),
    send: (job) =>
      sendQueuedEmail((job.data as { emailId: string }).emailId, {
        finalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
      }),
  },
};
