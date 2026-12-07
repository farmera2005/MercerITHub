import "server-only";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { BadRequestError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import { getSetting } from "@/server/settings";
import {
  AUDIENCES,
  defaultFor,
  isNotificationEvent,
  NOTIFICATION_EVENTS,
  type NotificationEvent,
  type NotifyChannel,
  type TeamsReach,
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

/** Whether the person has used Teams, and whether the bot can message them (their Teams defaults). */
export async function teamsReachOf(userId: string): Promise<TeamsReach> {
  const [user, chat] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { teamsUsedAt: true } }),
    db.teamsConversationRef.findFirst({ where: { userId }, select: { id: true } }),
  ]);
  return { usedTeams: !!user?.teamsUsedAt, reachable: !!chat };
}

/**
 * The person's settings: in the app, by email, and in Teams (shown once Teams is on in IT Hub;
 * `teams` says so, and whether the bot can reach them yet).
 */
export async function getPreferences(actor: Actor) {
  const [rows, reach, teamsOn] = await Promise.all([
    db.notificationPreference.findMany({ where: { userId: actor.userId } }),
    teamsReachOf(actor.userId),
    getSetting("teams.enabled"),
  ]);
  const shown = new Set(audiencesFor(actor).map((a) => a.id));
  const prefs = (Object.keys(NOTIFICATION_EVENTS) as NotificationEvent[])
    .filter((e) => shown.has(NOTIFICATION_EVENTS[e].audience))
    .map((event) => {
      const def = NOTIFICATION_EVENTS[event];
      const pick = (channel: NotifyChannel) =>
        rows.find((r) => r.event === event && r.channel === channel)?.enabled ?? defaultFor(event, channel, reach);
      return {
        event,
        label: def.label,
        audience: def.audience,
        IN_APP: pick("IN_APP"),
        EMAIL: pick("EMAIL"),
        TEAMS: pick("TEAMS"),
      };
    });
  return { prefs, teams: teamsOn ? { reachable: reach.reachable } : null };
}

/** Saves the choices that differ from the defaults (and forgets the ones back at the default). */
export async function savePreferences(actor: Actor, raw: NotificationPrefsInput) {
  const input = NotificationPrefsInput.parse(raw);
  for (const p of input.prefs)
    if (!isNotificationEvent(p.event)) throw new BadRequestError(`Unknown event ${p.event}.`);
  const reach = await teamsReachOf(actor.userId);
  return mutate(actor, async (tx) => {
    const before = await tx.notificationPreference.findMany({ where: { userId: actor.userId } });
    let changed = 0;
    for (const p of input.prefs) {
      // A choice that matches today's default isn't stored, so Teams' default can still follow
      // the person (on once they start using the bot or the tab).
      const def = defaultFor(p.event, p.channel, reach);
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
