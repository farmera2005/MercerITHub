import "server-only";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { afterCommit } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { getSettingFresh } from "@/server/settings";

/**
 * What the ticket service calls when a ticket changes (PLAN.md §13.1 D): the ticket's cards in
 * Teams chats are updated in place, and IT's public replies are sent as messages. Called inside
 * the service's mutate(); the jobs are queued once it commits, and only for tickets with a card.
 * Kept light (no Teams SDK): the ticket service imports it everywhere.
 */

/** Changes within this window share one update, which runs once the window has passed. */
const BATCH_MS = 2_000;

/**
 * The ticket has a card in someone's chat, and Teams is on. The setting is read fresh (only for
 * tickets with a card): this module's cached copy can lag a change made elsewhere by 30 seconds.
 */
async function hasCard(ticketId: string): Promise<boolean> {
  const card = await db.teamsCard.findFirst({ where: { ticketId, kind: "TICKET" }, select: { id: true } });
  return !!card && (await getSettingFresh("teams.enabled"));
}

/** The ticket moved (status, who has it, a message, a rating): refresh its cards. */
export function queueTeamsTicketCard(ticketId: string): void {
  afterCommit(async () => {
    try {
      if (!(await hasCard(ticketId))) return;
      const slot = Math.floor(Date.now() / BATCH_MS);
      await enqueue(
        "teams",
        "ticketCard",
        { ticketId },
        { jobId: `card-${ticketId}-${slot}`, delay: BATCH_MS, removeOnComplete: true, removeOnFail: 100 },
      );
    } catch (err) {
      logger.warn({ err: (err as Error).message }, "Teams: couldn't queue a ticket card update");
    }
  });
}

/** IT replied in public: the message goes to the chats where the ticket has a card. */
export function queueTeamsItReply(ticketId: string, commentId: string): void {
  afterCommit(async () => {
    try {
      if (!(await hasCard(ticketId))) return;
      await enqueue(
        "teams",
        "ticketReply",
        { commentId },
        { jobId: `reply-${commentId}`, removeOnComplete: true, removeOnFail: 100 },
      );
    } catch (err) {
      logger.warn({ err: (err as Error).message }, "Teams: couldn't queue IT's reply");
    }
  });
}
