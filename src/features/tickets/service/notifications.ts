import "server-only";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { BadRequestError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import {
  AUDIENCES,
  isNotificationEvent,
  NOTIFICATION_EVENTS,
  type NotificationEvent,
  type NotifyChannel,
} from "../notifications/events";
import { MarkReadInput, NotificationPrefsInput } from "../schemas";

/** The notification center and each person's notification settings (PLAN.md §10.2). */

export async function listNotifications(actor: Actor, take = 50) {
  return db.notification.findMany({
    where: { userId: actor.userId },
    orderBy: { createdAt: "desc" },
    take,
    select: { id: true, event: true, title: true, body: true, link: true, readAt: true, createdAt: true },
  });
}

export function unreadNotifications(actor: Actor) {
  return db.notification.count({ where: { userId: actor.userId, readAt: null } });
}

/**
 * Marks the actor's own notifications read. Written directly, without an audit event: it's the
 * person's own reading state, like the recently viewed pages.
 */
export async function markRead(actor: Actor, raw: MarkReadInput, now = new Date()) {
  const input = MarkReadInput.parse(raw);
  const r = await db.notification.updateMany({
    where: { userId: actor.userId, readAt: null, ...("ids" in input ? { id: { in: input.ids } } : {}) },
    data: { readAt: now },
  });
  return { marked: r.count };
}

/** The audiences this person sees settings for (agents' events only for people who work tickets). */
export function audiencesFor(actor: Actor) {
  return AUDIENCES.filter(
    (a) => (a.id !== "agent" || can(actor, "tickets.work")) && (a.id !== "admin" || can(actor, "ai.configure")),
  );
}

export async function getPreferences(actor: Actor) {
  const rows = await db.notificationPreference.findMany({ where: { userId: actor.userId } });
  const shown = new Set(audiencesFor(actor).map((a) => a.id));
  return (Object.keys(NOTIFICATION_EVENTS) as NotificationEvent[])
    .filter((e) => shown.has(NOTIFICATION_EVENTS[e].audience))
    .map((event) => {
      const def = NOTIFICATION_EVENTS[event];
      const pick = (channel: NotifyChannel) =>
        rows.find((r) => r.event === event && r.channel === channel)?.enabled ?? def.defaults[channel];
      return { event, label: def.label, audience: def.audience, IN_APP: pick("IN_APP"), EMAIL: pick("EMAIL") };
    });
}

/** Saves the choices that differ from the defaults (and forgets the ones back at the default). */
export async function savePreferences(actor: Actor, raw: NotificationPrefsInput) {
  const input = NotificationPrefsInput.parse(raw);
  for (const p of input.prefs)
    if (!isNotificationEvent(p.event)) throw new BadRequestError(`Unknown event ${p.event}.`);
  return mutate(actor, async (tx) => {
    const before = await tx.notificationPreference.findMany({ where: { userId: actor.userId } });
    let changed = 0;
    for (const p of input.prefs) {
      const def = NOTIFICATION_EVENTS[p.event as NotificationEvent].defaults[p.channel];
      const row = before.find((r) => r.event === p.event && r.channel === p.channel);
      if (p.enabled === def) {
        if (row) {
          await tx.notificationPreference.delete({
            where: { userId_event_channel: { userId: actor.userId, event: p.event, channel: p.channel } },
          });
          changed++;
        }
      } else if (!row || row.enabled !== p.enabled) {
        await tx.notificationPreference.upsert({
          where: { userId_event_channel: { userId: actor.userId, event: p.event, channel: p.channel } },
          create: { userId: actor.userId, event: p.event, channel: p.channel, enabled: p.enabled },
          update: { enabled: p.enabled },
        });
        changed++;
      }
    }
    if (!changed) return unchanged();
    await audit(tx, {
      action: "notification.preferences",
      entityType: "user",
      entityId: actor.userId,
      summary: `Changed ${changed} notification setting${changed === 1 ? "" : "s"}`,
      after: { prefs: input.prefs },
    });
    return { changed };
  });
}
