import "server-only";
import type { Priority, SlaKind, TicketType } from "@/generated/prisma/enums";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db, type Tx } from "@/server/db";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import { PAUSES_SLA, ticketKey } from "../state-machines";
import {
  addBusinessMinutes,
  businessMinutesBetween,
  localParts,
  scheduleFor,
  type CalendarData,
  type Schedule,
} from "../sla/business-time";
import { seasonalCalendarId, type SeasonData } from "../sla/seasons";
import { notify } from "./notify";

/**
 * SLA clocks (PLAN.md §10.2): a response and a resolution clock per ticket, on the calendar of
 * the ticket's SLA policy (a site's own calendar for business hours; a seasonal calendar on its
 * dates). Pausing stores the business time spent paused, so the due time is always
 * start + target + paused, on the calendar.
 */

const day = (d: Date) => d.toISOString().slice(0, 10);

async function calendarData(tx: Tx, id: string): Promise<CalendarData | null> {
  const c = await tx.calendar.findUnique({ where: { id }, include: { hours: true, holidays: true } });
  if (!c) return null;
  return {
    timezone: c.timezone,
    is24x7: c.is24x7,
    hours: c.hours,
    holidays: c.holidays.map((h) => day(h.date)),
  };
}

export async function loadSeasons(tx: Tx): Promise<SeasonData[]> {
  const rows = await tx.seasonalPeriod.findMany({ include: { divisions: true } });
  return rows.map((s) => ({
    startsOn: day(s.startsOn),
    endsOn: day(s.endsOn),
    repeatsYearly: s.repeatsYearly,
    overrideCalendarId: s.overrideCalendarId,
    raiseImpactTo: s.raiseImpactTo,
    divisionIds: s.divisions.map((d) => d.divisionId),
  }));
}

interface TicketForSla {
  id: string;
  type: TicketType;
  priority: Priority;
  status: string;
  divisionId: string | null;
  siteId: string | null;
}

/** The schedule a ticket's clocks run on for a policy. */
async function scheduleFor_(tx: Tx, policyCalendarId: string, t: Pick<TicketForSla, "divisionId" | "siteId">) {
  let base = await calendarData(tx, policyCalendarId);
  if (!base) throw new Error(`SLA calendar ${policyCalendarId} is missing.`);
  if (!base.is24x7 && t.siteId) {
    const site = await tx.site.findUnique({ where: { id: t.siteId }, select: { calendarId: true } });
    if (site?.calendarId) base = (await calendarData(tx, site.calendarId)) ?? base;
  }
  if (base.is24x7) return scheduleFor(base);
  const seasons = await loadSeasons(tx);
  const overrides = new Map<string, CalendarData | null>();
  for (const id of new Set(seasons.map((s) => s.overrideCalendarId).filter((x): x is string => !!x))) {
    overrides.set(id, await calendarData(tx, id));
  }
  return scheduleFor(base, (date) => {
    const id = seasonalCalendarId(seasons, date, t.divisionId);
    return id ? (overrides.get(id) ?? null) : null;
  });
}

export async function findPolicy(tx: Tx, type: TicketType, priority: Priority) {
  return tx.slaPolicy.findFirst({
    where: { isActive: true, priority, ticketTypes: { has: type } },
    orderBy: { createdAt: "asc" },
  });
}

type Policy = NonNullable<Awaited<ReturnType<typeof findPolicy>>>;
const targetOf = (p: Policy, kind: SlaKind) => (kind === "RESPONSE" ? p.responseMinutes : p.resolutionMinutes);

function dueTimes(s: Schedule, startedAt: Date, target: number | null, pausedMinutes: number, warnPercent: number) {
  if (target === null) return { dueAt: null, warnAt: null };
  return {
    dueAt: addBusinessMinutes(s, startedAt, target + pausedMinutes),
    warnAt: addBusinessMinutes(s, startedAt, (target * warnPercent) / 100 + pausedMinutes),
  };
}

/** Mirrors the clocks' due times on the ticket, for queue sorting ("Breaching soon"). */
async function mirrorDueTimes(tx: Tx, ticketId: string) {
  const clocks = await tx.ticketSla.findMany({ where: { ticketId } });
  const due = (k: SlaKind) => {
    const c = clocks.find((x) => x.kind === k);
    return c && !c.metAt ? c.dueAt : null;
  };
  await tx.ticket.update({
    where: { id: ticketId },
    data: { responseDueAt: due("RESPONSE"), resolutionDueAt: due("RESOLUTION") },
  });
}

/** New ticket: start both clocks (or none, if no policy covers its priority). */
export async function startClocks(tx: Tx, t: TicketForSla, now: Date): Promise<void> {
  const policy = await findPolicy(tx, t.type, t.priority);
  if (!policy) return;
  const s = await scheduleFor_(tx, policy.calendarId, t);
  for (const kind of ["RESPONSE", "RESOLUTION"] as const) {
    const { dueAt, warnAt } = dueTimes(s, now, targetOf(policy, kind), 0, policy.warnAtPercent);
    await tx.ticketSla.create({ data: { ticketId: t.id, kind, policyId: policy.id, startedAt: now, dueAt, warnAt } });
    await tx.slaEvent.create({
      data: { ticketId: t.id, kind, event: "STARTED", occurredAt: now, dueAt, details: { policy: policy.name } },
    });
  }
  if (PAUSES_SLA.includes(t.status as never)) await pauseClocks(tx, t.id, now, t.status);
  await mirrorDueTimes(tx, t.id);
}

/** Pending or awaiting approval: running clocks stop. */
export async function pauseClocks(tx: Tx, ticketId: string, now: Date, reason: string): Promise<void> {
  const clocks = await tx.ticketSla.findMany({ where: { ticketId, metAt: null, pausedAt: null } });
  for (const c of clocks) {
    await tx.ticketSla.update({ where: { id: c.id }, data: { pausedAt: now, dueAt: null, warnAt: null } });
    await tx.slaEvent.create({
      data: { ticketId, kind: c.kind, event: "PAUSED", occurredAt: now, details: { reason } },
    });
  }
  if (clocks.length) await mirrorDueTimes(tx, ticketId);
}

/**
 * Restarts paused clocks: the business time spent paused moves the due time later. With
 * `reopen`, a met resolution clock runs again too (a resolved ticket reopened).
 */
export async function resumeClocks(tx: Tx, t: TicketForSla, now: Date, opts: { reopen?: boolean } = {}) {
  const clocks = await tx.ticketSla.findMany({
    where: {
      ticketId: t.id,
      pausedAt: { not: null },
      ...(opts.reopen ? { OR: [{ metAt: null }, { kind: "RESOLUTION" }] } : { metAt: null }),
    },
    include: { policy: true },
  });
  for (const c of clocks) {
    const s = await scheduleFor_(tx, c.policy.calendarId, t);
    const pausedMinutes = c.pausedSeconds / 60 + businessMinutesBetween(s, c.pausedAt!, now);
    const { dueAt, warnAt } = dueTimes(
      s,
      c.startedAt,
      targetOf(c.policy, c.kind),
      pausedMinutes,
      c.policy.warnAtPercent,
    );
    await tx.ticketSla.update({
      where: { id: c.id },
      data: {
        pausedAt: null,
        metAt: null,
        pausedSeconds: Math.round(pausedMinutes * 60),
        dueAt,
        warnAt: c.warnedAt ? null : warnAt,
      },
    });
    await tx.slaEvent.create({
      data: {
        ticketId: t.id,
        kind: c.kind,
        event: "RESUMED",
        occurredAt: now,
        dueAt,
        details: opts.reopen && c.metAt ? { reopened: true } : undefined,
      },
    });
  }
  if (clocks.length) await mirrorDueTimes(tx, t.id);
}

/**
 * A target reached: the first reply (response), or resolved / fulfilled (resolution). The
 * resolution clock is also paused then, so a reopen continues from where it stopped.
 */
export async function markMet(tx: Tx, ticketId: string, kind: SlaKind, now: Date): Promise<void> {
  const c = await tx.ticketSla.findUnique({ where: { ticketId_kind: { ticketId, kind } } });
  if (!c || c.metAt) return;
  await tx.ticketSla.update({
    where: { id: c.id },
    data: { metAt: now, warnAt: null, pausedAt: kind === "RESOLUTION" ? (c.pausedAt ?? now) : c.pausedAt },
  });
  await tx.slaEvent.create({
    data: { ticketId, kind, event: "MET", occurredAt: now, dueAt: c.dueAt, details: { late: !!c.breachedAt } },
  });
  await mirrorDueTimes(tx, ticketId);
}

/** Rejected, cancelled or merged before the targets were met: the clocks stop for good. */
export async function cancelClocks(tx: Tx, ticketId: string, now: Date, reason: string): Promise<void> {
  const clocks = await tx.ticketSla.findMany({ where: { ticketId, metAt: null } });
  for (const c of clocks) {
    await tx.ticketSla.update({
      where: { id: c.id },
      data: { dueAt: null, warnAt: null, pausedAt: c.pausedAt ?? now },
    });
    await tx.slaEvent.create({
      data: { ticketId, kind: c.kind, event: "CANCELLED", occurredAt: now, details: { reason } },
    });
  }
  if (clocks.length) await mirrorDueTimes(tx, ticketId);
}

/** Priority changed: clocks follow the new priority's policy, from the original start. */
export async function recalculateClocks(tx: Tx, t: TicketForSla, now: Date): Promise<void> {
  const policy = await findPolicy(tx, t.type, t.priority);
  const clocks = await tx.ticketSla.findMany({ where: { ticketId: t.id } });
  if (!clocks.length) {
    if (policy) await startClocks(tx, t, now);
    return;
  }
  if (!policy) {
    await cancelClocks(tx, t.id, now, `no SLA policy for ${t.priority}`);
    return;
  }
  const s = await scheduleFor_(tx, policy.calendarId, t);
  for (const c of clocks) {
    if (c.metAt) continue;
    const pausedMinutes = c.pausedSeconds / 60 + (c.pausedAt ? businessMinutesBetween(s, c.pausedAt, now) : 0);
    const times = dueTimes(s, c.startedAt, targetOf(policy, c.kind), c.pausedSeconds / 60, policy.warnAtPercent);
    const stillPaused = !!c.pausedAt;
    const future = times.dueAt && times.dueAt > now;
    await tx.ticketSla.update({
      where: { id: c.id },
      data: {
        policyId: policy.id,
        dueAt: stillPaused ? null : times.dueAt,
        warnAt: stillPaused ? null : times.warnAt && times.warnAt > now ? times.warnAt : null,
        ...(future ? { breachedAt: null, warnedAt: times.warnAt && times.warnAt > now ? null : c.warnedAt } : {}),
      },
    });
    await tx.slaEvent.create({
      data: {
        ticketId: t.id,
        kind: c.kind,
        event: "RECALCULATED",
        occurredAt: now,
        dueAt: stillPaused ? null : times.dueAt,
        details: { policy: policy.name, priority: t.priority, wasDue: c.dueAt?.toISOString() ?? null, pausedMinutes },
      },
    });
  }
  await mirrorDueTimes(tx, t.id);
}

/** For the ticket page: when a time falls, in words and in the calendar's zone. */
export function describeDue(dueAt: Date, timezone: string): string {
  const { date, minute } = localParts(dueAt, timezone);
  const m = Math.round(minute);
  return `${date} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// ─────────────────────────────────────────────── The sweep (worker, every minute)

/**
 * Warnings at the warn % and breaches at the due time, for clocks that are running. Each one is
 * its own transaction with an audit event and notifications to the assignee, the group's team
 * lead and the group's mailbox (breaches) or the assignee (warnings; the group if unassigned).
 */
export async function sweepSlaClocks(now = new Date()): Promise<{ warned: number; breached: number }> {
  let warned = 0;
  let breached = 0;
  const running = { metAt: null, pausedAt: null } as const;
  const due = await db.ticketSla.findMany({
    where: {
      ...running,
      OR: [
        { breachedAt: null, dueAt: { lte: now } },
        { warnedAt: null, breachedAt: null, warnAt: { lte: now } },
      ],
      ticket: { deletedAt: null },
    },
    select: { id: true },
    take: 500,
  });
  for (const { id } of due) {
    try {
      const outcome = await mutate(systemActor(), async (tx) => {
        const c = await tx.ticketSla.findUnique({
          where: { id },
          include: {
            ticket: {
              select: {
                id: true,
                type: true,
                number: true,
                title: true,
                assigneeId: true,
                assignmentGroup: {
                  select: { id: true, teamLeadId: true, email: true, members: { select: { userId: true } } },
                },
              },
            },
          },
        });
        if (!c || c.metAt || c.pausedAt) return { kind: "none" as const };
        const t = c.ticket;
        const key = ticketKey(t);
        const what = c.kind === "RESPONSE" ? "response" : "resolution";
        const group = t.assignmentGroup;
        if (!c.breachedAt && c.dueAt && c.dueAt <= now) {
          await tx.ticketSla.update({ where: { id }, data: { breachedAt: now, warnAt: null } });
          await tx.slaEvent.create({
            data: { ticketId: t.id, kind: c.kind, event: "BREACHED", occurredAt: now, dueAt: c.dueAt },
          });
          await audit(tx, {
            action: "ticket.sla.breached",
            entityType: "ticket",
            entityId: t.id,
            summary: `${key}: ${what} SLA breached`,
            after: { kind: c.kind, dueAt: c.dueAt },
          });
          await notify(tx, {
            userIds: [
              t.assigneeId,
              group?.teamLeadId,
              ...(!t.assigneeId ? (group?.members ?? []).map((m) => m.userId) : []),
            ],
            emails: [group?.email],
            event: "ticket.sla.breached",
            title: `${key} breached its ${what} SLA`,
            body: t.title,
            link: `/tickets/${key}`,
            ticketId: t.id,
          });
          return { kind: "breached" as const };
        }
        if (!c.warnedAt && !c.breachedAt && c.warnAt && c.warnAt <= now) {
          await tx.ticketSla.update({ where: { id }, data: { warnedAt: now } });
          await tx.slaEvent.create({
            data: { ticketId: t.id, kind: c.kind, event: "WARNING", occurredAt: now, dueAt: c.dueAt },
          });
          await audit(tx, {
            action: "ticket.sla.warning",
            entityType: "ticket",
            entityId: t.id,
            summary: `${key}: ${what} SLA due soon`,
            after: { kind: c.kind, dueAt: c.dueAt },
          });
          await notify(tx, {
            userIds: t.assigneeId ? [t.assigneeId] : (group?.members ?? []).map((m) => m.userId),
            event: "ticket.sla.warning",
            title: `${key}: ${what} due soon`,
            body: t.title,
            link: `/tickets/${key}`,
            ticketId: t.id,
          });
          return { kind: "warned" as const };
        }
        return { kind: "none" as const };
      });
      if (outcome.kind === "breached") breached++;
      if (outcome.kind === "warned") warned++;
    } catch (err) {
      logger.error({ err, clockId: id }, "SLA sweep failed for a clock");
    }
  }
  return { warned, breached };
}
