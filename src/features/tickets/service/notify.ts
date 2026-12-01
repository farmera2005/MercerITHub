import "server-only";
import type { Tx } from "@/server/db";

/**
 * Ticket notifications. Writes in-app notifications in the caller's transaction; §10.3.9 adds
 * email (by each person's preferences) through the same function, so callers don't change.
 */
export interface NotifyInput {
  /** People to tell; the actor, SYSTEM users and duplicates are left out. */
  userIds: Array<string | null | undefined>;
  /** "ticket.assigned", "ticket.sla.breached"... (preferences are per event). */
  event: string;
  title: string;
  body?: string;
  link?: string;
  ticketId?: string;
  /** Who caused it (not notified about their own action). */
  actorId?: string;
  /** Team mailboxes and other addresses with no IT Hub account (email only, §10.3.9). */
  emails?: Array<string | null | undefined>;
}

export interface NotifyResult {
  userIds: string[];
  emails: string[];
}

export async function notify(tx: Tx, n: NotifyInput): Promise<NotifyResult> {
  const wanted = [...new Set(n.userIds.filter((u): u is string => !!u && u !== n.actorId))];
  const users = wanted.length
    ? await tx.user.findMany({
        where: { id: { in: wanted }, isActive: true, kind: { not: "SYSTEM" } },
        select: { id: true },
      })
    : [];
  if (users.length) {
    await tx.notification.createMany({
      data: users.map((u) => ({
        userId: u.id,
        event: n.event,
        title: n.title.slice(0, 300),
        body: n.body?.slice(0, 1000),
        link: n.link,
        ticketId: n.ticketId,
      })),
    });
  }
  return { userIds: users.map((u) => u.id), emails: [...new Set((n.emails ?? []).filter((e): e is string => !!e))] };
}
