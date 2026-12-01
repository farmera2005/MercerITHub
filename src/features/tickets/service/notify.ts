import "server-only";
import type { Tx } from "@/server/db";
import { config } from "@/server/config";
import { absoluteUrl, queueEmail, queueTicketEmail, renderEmail, type EmailButton } from "../email/outgoing";
import { isNotificationEvent, NOTIFICATION_EVENTS, type NotifyChannel } from "../notifications/events";
import { ticketKey } from "../state-machines";

/**
 * Notifications (PLAN.md §10.2, proposal H): in-app notifications and email, per each person's
 * preferences for the event (defaults in notifications/events.ts). Written in the caller's
 * transaction: the in-app rows, and the email queued for the worker to send (the outbox).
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
}

export interface NotifyResult {
  userIds: string[];
  emails: string[];
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Which of these people want the event on each channel (their settings, else the default). */
async function wanting(tx: Tx, userIds: string[], event: string) {
  const def = isNotificationEvent(event) ? NOTIFICATION_EVENTS[event].defaults : { IN_APP: true, EMAIL: false };
  const prefs = userIds.length
    ? await tx.notificationPreference.findMany({
        where: { userId: { in: userIds }, event, channel: { in: ["IN_APP", "EMAIL"] } },
      })
    : [];
  const on = (userId: string, channel: NotifyChannel) =>
    prefs.find((p) => p.userId === userId && p.channel === channel)?.enabled ?? def[channel];
  return {
    inApp: userIds.filter((u) => on(u, "IN_APP")),
    email: userIds.filter((u) => on(u, "EMAIL")),
  };
}

export async function notify(tx: Tx, n: NotifyInput): Promise<NotifyResult> {
  const wanted = [...new Set(n.userIds.filter((u): u is string => !!u && u !== n.actorId))];
  const users = wanted.length
    ? await tx.user.findMany({
        where: { id: { in: wanted }, isActive: true, kind: { not: "SYSTEM" } },
        select: { id: true, email: true },
      })
    : [];
  const who = await wanting(
    tx,
    users.map((u) => u.id),
    n.event,
  );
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
  return { userIds: who.inApp, emails: to };
}
