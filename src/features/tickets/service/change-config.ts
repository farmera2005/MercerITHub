import "server-only";
import type { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { BUSINESS_TZ } from "@/lib/format";
import type { Actor } from "@/server/actor";
import { audit, changedFields } from "@/server/audit";
import { assertCan, can } from "@/server/authz";
import { db } from "@/server/db";
import { BadRequestError, ConflictError, NotFoundError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import { getSetting, riskQuestionnaire, writeSetting } from "@/server/settings";
import { fromLocalInput, overlaps } from "../change-rules";
import { BlackoutWindowInput, ChangeSettingsInput, StandardTemplateDefaults, StandardTemplateInput } from "../schemas";
import { ticketKey } from "../state-machines";
import { listAgents, listAssignmentGroups, listServices } from "./config";
import { listSites } from "@/features/admin/sites";

/**
 * Admin → Changes (PLAN.md §13.1 H–J, `changes.configure`): the approval group (a directory
 * group, decision 48), the risk questions, Standard change templates (none to start, decision
 * 49), blackout windows and the Known errors book. Plus the change calendar (proposal I).
 */

export async function getChangeConfig() {
  const [approvalGroupId, knownErrorBookId, riskQuestions, templates, blackouts, groups, books] = await Promise.all([
    getSetting("changes.approvalGroupId"),
    getSetting("problems.knownErrorBookId"),
    getSetting("changes.riskQuestions"),
    db.standardChangeTemplate.findMany({
      orderBy: { name: "asc" },
      include: { _count: { select: { changes: true } } },
    }),
    db.blackoutWindow.findMany({
      orderBy: { startsAt: "asc" },
      include: { services: { include: { service: { select: { id: true, name: true } } } } },
    }),
    db.group.findMany({
      where: { isActive: true, source: { in: ["AD", "ENTRA"] } },
      orderBy: { name: "asc" },
      select: { id: true, name: true, source: true, _count: { select: { members: true } } },
    }),
    db.book.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return {
    approvalGroupId: approvalGroupId || null,
    knownErrorBookId: knownErrorBookId || null,
    riskQuestions,
    templates: templates.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      isActive: t.isActive,
      approvedAt: t.approvedAt,
      uses: t._count.changes,
      defaults: StandardTemplateDefaults.parse(t.defaults ?? {}),
    })),
    blackouts: blackouts.map((b) => ({
      id: b.id,
      name: b.name,
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      blocking: b.blocking,
      reason: b.reason,
      services: b.services.map((s) => s.service),
    })),
    directoryGroups: groups.map((g) => ({ id: g.id, name: g.name, source: g.source, members: g._count.members })),
    books,
  };
}

/** What the change form offers. */
export async function changeFormOptions() {
  const [templates, questions, services, sites, agents, groups] = await Promise.all([
    listStandardTemplates(),
    getSetting("changes.riskQuestions"),
    listServices(),
    listSites(),
    listAgents(),
    listAssignmentGroups(),
  ]);
  return {
    templates,
    questions,
    services: services.filter((x) => x.isActive).map((x) => ({ id: x.id, name: x.name })),
    sites: sites.filter((x) => x.isActive).map((x) => ({ id: x.id, name: x.name })),
    agents: agents.map((a) => ({ id: a.id, name: a.name })),
    groups: groups.filter((g) => g.isActive).map((g) => ({ id: g.id, name: g.name })),
    timezone: BUSINESS_TZ,
  };
}

/** Templates in use, for the change form. */
export async function listStandardTemplates() {
  const rows = await db.standardChangeTemplate.findMany({ where: { isActive: true }, orderBy: { name: "asc" } });
  return rows.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    defaults: StandardTemplateDefaults.parse(t.defaults ?? {}),
  }));
}

export async function saveChangeSettings(actor: Actor, raw: z.input<typeof ChangeSettingsInput>) {
  assertCan(actor, "changes.configure");
  const input = ChangeSettingsInput.parse(raw);
  if (input.approvalGroupId) {
    const g = await db.group.findUnique({ where: { id: input.approvalGroupId } });
    if (!g?.isActive) throw new BadRequestError("That group isn't in IT Hub any more.");
    if (g.source === "MANUAL")
      throw new BadRequestError("Pick a directory group (AD or Entra): its members are managed in the directory.");
  }
  if (input.knownErrorBookId) {
    const b = await db.book.findFirst({ where: { id: input.knownErrorBookId, deletedAt: null } });
    if (!b) throw new BadRequestError("That book isn't there any more.");
  }
  return mutate(actor, async (tx) => {
    const a = await writeSetting(tx, actor, "changes.approvalGroupId", input.approvalGroupId ?? "");
    const b = await writeSetting(tx, actor, "problems.knownErrorBookId", input.knownErrorBookId ?? "");
    if (!a && !b) unchanged();
    return { changed: a || b };
  });
}

export async function saveRiskQuestions(actor: Actor, raw: z.input<typeof riskQuestionnaire>) {
  assertCan(actor, "changes.configure");
  const input = riskQuestionnaire.parse(raw);
  return mutate(actor, async (tx) => {
    const changed = await writeSetting(tx, actor, "changes.riskQuestions", input);
    if (!changed) unchanged();
    return { changed };
  });
}

// ─────────────────────────────────────────────── Standard templates

export async function saveStandardTemplate(actor: Actor, raw: StandardTemplateInput, now = new Date()) {
  assertCan(actor, "changes.configure");
  const input = StandardTemplateInput.parse(raw);
  const defaults = StandardTemplateDefaults.parse(input);
  if (defaults.serviceIds.length) {
    const n = await db.service.count({ where: { id: { in: defaults.serviceIds } } });
    if (n !== defaults.serviceIds.length) throw new BadRequestError("One of the services isn't there any more.");
  }
  return mutate(actor, async (tx) => {
    const data = {
      name: input.name,
      description: input.description,
      isActive: input.isActive,
      defaults: defaults as unknown as Prisma.InputJsonValue,
    };
    if (!input.id) {
      // Saved by an Admin: pre-approved from now on (that's what makes a change Standard).
      const t = await tx.standardChangeTemplate.create({
        data: { ...data, approvedById: actor.userId, approvedAt: now },
      });
      await audit(tx, {
        action: "change_template.create",
        entityType: "standard_change_template",
        entityId: t.id,
        summary: `Standard change "${t.name}" added`,
        after: data,
      });
      return { id: t.id };
    }
    const before = await tx.standardChangeTemplate.findUnique({ where: { id: input.id } });
    if (!before) throw new NotFoundError("Template not found.");
    const diff = changedFields(
      {
        name: before.name,
        description: before.description,
        isActive: before.isActive,
        defaults: JSON.stringify(before.defaults),
      },
      { name: data.name, description: data.description, isActive: data.isActive, defaults: JSON.stringify(defaults) },
    );
    if (!Object.keys(diff.after).length) {
      unchanged();
      return { id: before.id };
    }
    await tx.standardChangeTemplate.update({
      where: { id: before.id },
      data: { ...data, approvedById: actor.userId, approvedAt: now },
    });
    await audit(tx, {
      action: "change_template.update",
      entityType: "standard_change_template",
      entityId: before.id,
      summary: `Standard change "${data.name}" updated`,
      before: diff.before,
      after: diff.after,
    });
    return { id: before.id };
  });
}

export async function deleteStandardTemplate(actor: Actor, id: string) {
  assertCan(actor, "changes.configure");
  return mutate(actor, async (tx) => {
    const t = await tx.standardChangeTemplate.findUnique({
      where: { id },
      include: { _count: { select: { changes: true } } },
    });
    if (!t) throw new NotFoundError("Template not found.");
    if (t._count.changes)
      throw new ConflictError("Changes were made from it, so it stays on record: turn it off instead.");
    await tx.standardChangeTemplate.delete({ where: { id } });
    await audit(tx, {
      action: "change_template.delete",
      entityType: "standard_change_template",
      entityId: id,
      summary: `Standard change "${t.name}" deleted`,
      before: { name: t.name },
    });
    return { id };
  });
}

// ─────────────────────────────────────────────── Blackout windows

export async function saveBlackoutWindow(actor: Actor, raw: BlackoutWindowInput) {
  assertCan(actor, "changes.configure");
  const input = BlackoutWindowInput.parse(raw);
  const serviceIds = [...new Set(input.serviceIds)];
  if (serviceIds.length && (await db.service.count({ where: { id: { in: serviceIds } } })) !== serviceIds.length)
    throw new BadRequestError("One of the services isn't there any more.");
  const data = {
    name: input.name,
    startsAt: fromLocalInput(input.startsAt, BUSINESS_TZ),
    endsAt: fromLocalInput(input.endsAt, BUSINESS_TZ),
    blocking: input.blocking,
    reason: input.reason,
  };
  return mutate(actor, async (tx) => {
    const describe = (x: typeof data, services: string[]) => ({
      ...x,
      startsAt: x.startsAt.toISOString(),
      endsAt: x.endsAt.toISOString(),
      services: [...services].sort().join(","),
    });
    if (!input.id) {
      const b = await tx.blackoutWindow.create({
        data: { ...data, services: { create: serviceIds.map((serviceId) => ({ serviceId })) } },
      });
      await audit(tx, {
        action: "blackout.create",
        entityType: "blackout_window",
        entityId: b.id,
        summary: `Blackout window "${b.name}" added${b.blocking ? " (blocking)" : ""}`,
        after: describe(data, serviceIds),
      });
      return { id: b.id };
    }
    const before = await tx.blackoutWindow.findUnique({ where: { id: input.id }, include: { services: true } });
    if (!before) throw new NotFoundError("Blackout window not found.");
    const diff = changedFields(
      describe(
        before,
        before.services.map((s) => s.serviceId),
      ),
      describe(data, serviceIds),
    );
    if (!Object.keys(diff.after).length) {
      unchanged();
      return { id: before.id };
    }
    await tx.blackoutWindow.update({ where: { id: before.id }, data });
    await tx.blackoutWindowService.deleteMany({ where: { blackoutId: before.id } });
    await tx.blackoutWindowService.createMany({
      data: serviceIds.map((serviceId) => ({ blackoutId: before.id, serviceId })),
    });
    await audit(tx, {
      action: "blackout.update",
      entityType: "blackout_window",
      entityId: before.id,
      summary: `Blackout window "${data.name}" updated`,
      before: diff.before,
      after: diff.after,
    });
    return { id: before.id };
  });
}

export async function deleteBlackoutWindow(actor: Actor, id: string) {
  assertCan(actor, "changes.configure");
  return mutate(actor, async (tx) => {
    const b = await tx.blackoutWindow.findUnique({ where: { id } });
    if (!b) throw new NotFoundError("Blackout window not found.");
    await tx.blackoutWindow.delete({ where: { id } });
    await audit(tx, {
      action: "blackout.delete",
      entityType: "blackout_window",
      entityId: id,
      summary: `Blackout window "${b.name}" deleted`,
      before: { name: b.name, startsAt: b.startsAt.toISOString(), endsAt: b.endsAt.toISOString() },
    });
    return { id };
  });
}

// ─────────────────────────────────────────────── The calendar

/** Who sees Changes → Calendar: agents, and the change approval group (proposal J). */
export async function mayViewCalendar(actor: Actor): Promise<boolean> {
  const approvalGroupId = await getSetting("changes.approvalGroupId");
  return can(actor, "changes.viewCalendar", { type: "CHANGE_CALENDAR", approvalGroupId: approvalGroupId || null });
}

const DAY = 86_400_000;

/** A seasonal period's dates in a range (yearly ones repeat; DATE columns are UTC midnights). */
function seasonDates(
  s: { startsOn: Date; endsOn: Date; repeatsYearly: boolean },
  range: { start: Date; end: Date },
): Array<{ start: Date; end: Date }> {
  const span = (start: Date, endDay: Date) => ({ start, end: new Date(endDay.getTime() + DAY) });
  if (!s.repeatsYearly) {
    const d = span(s.startsOn, s.endsOn);
    return overlaps(d, range) ? [d] : [];
  }
  const out: Array<{ start: Date; end: Date }> = [];
  const crossesYear =
    s.endsOn.getUTCMonth() * 100 + s.endsOn.getUTCDate() < s.startsOn.getUTCMonth() * 100 + s.startsOn.getUTCDate();
  for (let y = range.start.getUTCFullYear() - 1; y <= range.end.getUTCFullYear(); y++) {
    const start = new Date(Date.UTC(y, s.startsOn.getUTCMonth(), s.startsOn.getUTCDate()));
    const endDay = new Date(Date.UTC(crossesYear ? y + 1 : y, s.endsOn.getUTCMonth(), s.endsOn.getUTCDate()));
    const d = span(start, endDay);
    if (overlaps(d, range)) out.push(d);
  }
  return out;
}

/**
 * The change calendar for a range: changes with a window in it (not drafts, cancelled or rejected
 * ones), blackout windows and seasonal periods such as harvest.
 */
export async function changeCalendar(actor: Actor, range: { start: Date; end: Date }) {
  if (!(await mayViewCalendar(actor))) throw new NotFoundError("Not found.");
  const [changes, blackouts, seasons] = await Promise.all([
    db.ticket.findMany({
      where: {
        type: "CHANGE",
        deletedAt: null,
        status: { notIn: ["DRAFT", "CANCELLED", "REJECTED"] },
        changeDetails: { plannedStart: { lt: range.end }, plannedEnd: { gt: range.start } },
      },
      include: {
        assignee: { select: { name: true } },
        changeDetails: {
          include: {
            services: { include: { service: { select: { name: true } } } },
            sites: { include: { site: { select: { name: true } } } },
          },
        },
      },
      orderBy: { changeDetails: { plannedStart: "asc" } },
    }),
    db.blackoutWindow.findMany({
      where: { startsAt: { lt: range.end }, endsAt: { gt: range.start } },
      include: { services: { include: { service: { select: { name: true } } } } },
      orderBy: { startsAt: "asc" },
    }),
    db.seasonalPeriod.findMany({ orderBy: { startsOn: "asc" } }),
  ]);
  return {
    canOpen: can(actor, "tickets.work"),
    changes: changes.map((t) => {
      const d = t.changeDetails!;
      return {
        id: t.id,
        key: ticketKey(t),
        title: t.title,
        status: t.status,
        changeType: d.changeType,
        riskLevel: d.riskLevel,
        start: d.plannedStart!,
        end: d.plannedEnd!,
        implementer: t.assignee?.name ?? null,
        services: d.services.map((s) => s.service.name),
        sites: d.sites.map((s) => s.site.name),
      };
    }),
    blackouts: blackouts.map((b) => ({
      id: b.id,
      name: b.name,
      start: b.startsAt,
      end: b.endsAt,
      blocking: b.blocking,
      services: b.services.map((s) => s.service.name),
    })),
    seasons: seasons.flatMap((s) => seasonDates(s, range).map((d) => ({ id: s.id, name: s.name, ...d }))),
  };
}
export type ChangeCalendar = Awaited<ReturnType<typeof changeCalendar>>;
