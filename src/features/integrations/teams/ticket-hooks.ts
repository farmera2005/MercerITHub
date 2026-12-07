import "server-only";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { afterCommit } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { getSettingFresh } from "@/server/settings";

/**
 * What the ticket service and notify() call (PLAN.md §13.1 D and F): a ticket's cards in Teams
 * (the requester's card, approval cards, the IT channel's P1/P2 post and the major-incident post)
 * are updated in place, IT's public replies are sent as messages, and notifications go to Teams.
 * Called inside the service's mutate(); the jobs are queued once it commits. Kept light (no Teams
 * SDK): the ticket service imports it everywhere.
 */

/** Changes within this window share one update, which runs once the window has passed. */
const BATCH_MS = 2_000;

/** Incidents that get a post in the IT channel (proposal F). */
export const CHANNEL_PRIORITIES = ["P1", "P2"] as const;

/**
 * The ticket has a card in Teams, or should have a channel post (a P1/P2 incident, a major
 * incident), and Teams is on. The setting is read fresh: this module's cached copy can lag a
 * change made elsewhere by 30 seconds.
 */
async function hasCard(ticketId: string, opts: { posts?: boolean } = {}): Promise<boolean> {
  const card = await db.teamsCard.findFirst({
    where: opts.posts ? { OR: [{ ticketId }, { approval: { ticketId } }] } : { ticketId, kind: "TICKET" },
    select: { id: true },
  });
  if (!card && opts.posts) {
    const t = await db.ticket.findUnique({
      where: { id: ticketId },
      select: { type: true, priority: true, isMajorIncident: true, deletedAt: true },
    });
    const post =
      t?.type === "INCIDENT" &&
      !t.deletedAt &&
      (t.isMajorIncident || (CHANNEL_PRIORITIES as readonly string[]).includes(t.priority ?? ""));
    if (!post) return false;
  } else if (!card) return false;
  return getSettingFresh("teams.enabled");
}

/**
 * The ticket moved (status, who has it, priority, a message, a rating, an approval decided):
 * refresh its cards and channel posts, or post it to the IT or announcements channel.
 */
export function queueTeamsTicketCard(ticketId: string): void {
  afterCommit(async () => {
    try {
      if (!(await hasCard(ticketId, { posts: true }))) return;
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

export interface TeamsNotification {
  userId: string;
  event: string;
  title: string;
  body?: string;
  /** IT Hub's page for it (a path). */
  link?: string;
  ticketId?: string;
}

/**
 * notify()'s Teams channel: a short card in each person's chat with the bot, or, for an approval
 * that needs them, the approval card they can decide on (proposal F).
 */
export function queueTeamsNotifications(items: TeamsNotification[], approvalId?: string): void {
  if (!items.length) return;
  afterCommit(async () => {
    for (const n of items) {
      try {
        if (approvalId)
          await enqueue(
            "teams",
            "approvalCard",
            { approvalId, userId: n.userId },
            { jobId: `approval-${approvalId}-${n.userId}`, removeOnComplete: true, removeOnFail: 100 },
          );
        else
          await enqueue(
            "teams",
            "notify",
            { ...n, title: n.title.slice(0, 300), body: n.body?.slice(0, 500) },
            { removeOnComplete: true, removeOnFail: 100 },
          );
      } catch (err) {
        logger.warn({ err: (err as Error).message }, "Teams: couldn't queue a notification");
      }
    }
  });
}
