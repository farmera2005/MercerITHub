import "server-only";
import { queueTeamsNotifications } from "@/features/integrations/teams/ticket-hooks";
import type { Tx } from "@/server/db";
import { config } from "@/server/config";
import { getSetting } from "@/server/settings";
import { absoluteUrl, queueEmail, queueTicketEmail, renderEmail, type EmailButton } from "../email/outgoing";
import { defaultFor, type NotifyChannel } from "../notifications/events";
import { ticketKey } from "../state-machines";

/**
 * Notifications (PLAN.md §10.2, proposal H; Teams §13.1 F): in the app, by email and in Teams,
 * per each person's preferences for the event (defaults in notifications/events.ts). Written in
 * the caller's transaction: the in-app rows, and the email queued for the worker to send (the
 * outbox). Teams messages are queued once it commits.
 */
export interface NotifyInput {
  /** People to tell; the actor, SYSTEM users, inactive users and duplicates are left out. */
  userIds: Array<string | null | undefined>;
  /** "ticket.assigned", "ticket.sla.breached"... (preferences are per event). */
  event: string;
  title: string;
  body?: string;
  link?: string;
  ticketId?: string;
  /** Who caused it (not notified about their own action). */
  actorId?: string;
  /** Team mailboxes and other addresses with no IT Hub account (email only). */
  emails?: Array<string | null | undefined>;
  /** How the email reads, when the default (title and body) isn't enough. */
  email?: {
    intro?: string | null;
    /** Sanitized HTML: a reply's text, a resolution. Default: the body as a paragraph. */
    html?: string;
    buttons?: EmailButton[];
    /** Threads as "Re: [INC-…]" (a reply in the ticket's conversation). */
    reply?: boolean;
    /** Addresses on Cc (people copied on the ticket from outside IT Hub). */
    cc?: Array<string | null | undefined>;
    /**
     * Not part of the ticket's conversation (an approval request: the approver decides in IT Hub,
     * and a reply to it shouldn't land on the ticket).
     */
    standalone?: boolean;
  };
  /** An approval that needs these people (approval.needed): Teams sends its card, to decide there. */
  approvalId?: string;
}

export interface NotifyResult {
  userIds: string[];
  emails: string[];
  /** People sent a Teams message (or an approval card). */
  teams: string[];
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * Which of these people want the event on each channel (their settings, else the default). Teams
 * only while it's on in IT Hub, and only for people the bot can message (the app is installed for
 * them).
 */
async function wanting(tx: Tx, users: Array<{ id: string; teamsUsedAt: Date | null }>, event: string) {
  const ids = users.map((u) => u.id);
  const teamsOn = ids.length > 0 && (await getSetting("teams.enabled"));
  const [prefs, chats] = ids.length
    ? await Promise.all([
        tx.notificationPreference.findMany({
          where: {
            userId: { in: ids },
            event,
            channel: { in: teamsOn ? ["IN_APP", "EMAIL", "TEAMS"] : ["IN_APP", "EMAIL"] },
          },
        }),
        teamsOn
          ? tx.teamsConversationRef.findMany({ where: { userId: { in: ids } }, select: { userId: true } })
          : Promise.resolve([]),
      ])
    : [[], []];
  const reachable = new Set(chats.map((c) => c.userId));
  const on = (u: (typeof users)[number], channel: NotifyChannel) =>
    prefs.find((p) => p.userId === u.id && p.channel === channel)?.enabled ??
    defaultFor(event, channel, { usedTeams: !!u.teamsUsedAt, reachable: reachable.has(u.id) });
  return {
    inApp: users.filter((u) => on(u, "IN_APP")).map((u) => u.id),
    email: users.filter((u) => on(u, "EMAIL")).map((u) => u.id),
    teams: teamsOn ? users.filter((u) => reachable.has(u.id) && on(u, "TEAMS")).map((u) => u.id) : [],
  };
}

/**
 * People whose chat with the bot already has the ticket's card hear about it there (the card
 * updates and IT's replies arrive as messages), not twice (§13.3.5).
 */
async function withoutTicketCards(tx: Tx, userIds: string[], ticketId: string | undefined): Promise<string[]> {
  if (!ticketId || !userIds.length) return userIds;
  const cards = await tx.teamsCard.findMany({
    where: { kind: "TICKET", ticketId, conversation: { userId: { in: userIds } } },
    select: { conversation: { select: { userId: true } } },
  });
  const has = new Set(cards.map((c) => c.conversation.userId));
  return userIds.filter((u) => !has.has(u));
}

export async function notify(tx: Tx, n: NotifyInput): Promise<NotifyResult> {
  const wanted = [...new Set(n.userIds.filter((u): u is string => !!u && u !== n.actorId))];
  const users = wanted.length
    ? await tx.user.findMany({
        where: { id: { in: wanted }, isActive: true, kind: { not: "SYSTEM" } },
        select: { id: true, email: true, teamsUsedAt: true },
      })
    : [];
  const who = await wanting(tx, users, n.event);
  if (who.inApp.length) {
    await tx.notification.createMany({
      data: who.inApp.map((userId) => ({
        userId,
        event: n.event,
        title: n.title.slice(0, 300),
        body: n.body?.slice(0, 1000),
        link: n.link,
        ticketId: n.ticketId,
      })),
    });
  }

  const extra = [...new Set((n.emails ?? []).filter((e): e is string => !!e))];
  const to = [...users.filter((u) => who.email.includes(u.id)).map((u) => u.email), ...extra];
  if (to.length) {
    const bodyHtml = n.email?.html ?? (n.body ? `<p>${esc(n.body).replace(/\n/g, "<br>")}</p>` : "");
    const ticket =
      n.ticketId && !n.email?.standalone
        ? await tx.ticket.findUnique({
            where: { id: n.ticketId },
            select: { id: true, type: true, number: true, title: true },
          })
        : null;
    if (ticket) {
      await queueTicketEmail(tx, {
        ticket: { id: ticket.id, key: ticketKey(ticket), title: ticket.title },
        to,
        cc: (n.email?.cc ?? []).filter((e): e is string => !!e),
        intro: n.email?.intro ?? (n.email?.html ? null : n.title),
        bodyHtml,
        buttons: n.email?.buttons,
        reply: n.email?.reply,
      });
    } else {
      const link = n.link ? await absoluteUrl(n.link) : null;
      const { html, text } = renderEmail({
        heading: config().APP_NAME,
        intro: n.email?.intro ?? n.title,
        bodyHtml,
        buttons: n.email?.buttons,
        link: link ? { label: `Open in ${config().APP_NAME}`, href: link } : null,
        footer: "You can change which emails you get under Notification settings.",
      });
      await queueEmail(tx, { to, subject: n.title, html, text });
    }
  }

  const teams = n.approvalId ? who.teams : await withoutTicketCards(tx, who.teams, n.ticketId);
  queueTeamsNotifications(
    teams.map((userId) => ({
      userId,
      event: n.event,
      title: n.title,
      body: n.body,
      link: n.link,
      ticketId: n.ticketId,
    })),
    n.approvalId,
  );
  return { userIds: who.inApp, emails: to, teams };
}
