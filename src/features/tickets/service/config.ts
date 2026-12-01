import "server-only";
import { sanitizeHtml } from "@/features/docs/content/sanitize";
import { Prisma } from "@/generated/prisma/client";
import type { Level, Priority, TicketType } from "@/generated/prisma/enums";
import { systemActor, type Actor } from "@/server/actor";
import { audit, changedFields } from "@/server/audit";
import { can, rolesWith } from "@/server/authz";
import { db, type Tx } from "@/server/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import {
  AssignmentGroupInput,
  CalendarInput,
  CannedResponseInput,
  CategoryInput,
  HolidayInput,
  HolidayRule,
  PriorityMatrixInput,
  SeasonalPeriodInput,
  ServiceInput,
  SetActiveInput,
  SlaPolicyInput,
} from "../schemas";
import { describeRule, holidayDate } from "../sla/holidays";

/**
 * Service desk settings (Admin, PLAN.md §10.3.2). Each save is one transaction with its audit
 * event. Things tickets point at (services, categories, groups, policies) are turned off rather
 * than deleted, so old tickets keep their values.
 */

const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === "P2002";

async function uniqueOr<T>(fn: () => Promise<T>, message: string): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError(message);
    throw err;
  }
}

// ─────────────────────────────────────────────── Services

export function listServices() {
  return db.service.findMany({
    orderBy: [{ isActive: "desc" }, { sortOrder: "asc" }, { name: "asc" }],
    include: { ownerGroup: { select: { id: true, name: true } }, _count: { select: { tickets: true } } },
  });
}

export async function saveService(actor: Actor, raw: ServiceInput) {
  const input = ServiceInput.parse(raw);
  const { id, ...data } = input;
  return uniqueOr(
    () =>
      mutate(actor, async (tx) => {
        const before = id ? await tx.service.findUnique({ where: { id } }) : null;
        if (id && !before) throw new NotFoundError("Service not found.");
        const row = before
          ? await tx.service.update({ where: { id: before.id }, data })
          : await tx.service.create({ data: { ...data, sortOrder: await tx.service.count() } });
        await audit(tx, {
          action: before ? "service.update" : "service.create",
          entityType: "service",
          entityId: row.id,
          summary: `${before ? "Updated" : "Added"} service ${row.name}`,
          ...(before ? changedFields(before, data) : { after: data }),
        });
        return row;
      }),
    "Another service already has that name.",
  );
}

// ─────────────────────────────────────────────── Categories

/** Top-level categories with their subcategories, in order. */
export async function listCategoryTree() {
  const rows = await db.category.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: { defaultGroup: { select: { id: true, name: true } } },
  });
  return rows.filter((c) => !c.parentId).map((c) => ({ ...c, children: rows.filter((x) => x.parentId === c.id) }));
}

export async function saveCategory(actor: Actor, raw: CategoryInput) {
  const input = CategoryInput.parse(raw);
  const { id, ...data } = input;
  return uniqueOr(
    () =>
      mutate(actor, async (tx) => {
        if (data.parentId) {
          const parent = await tx.category.findUnique({ where: { id: data.parentId } });
          if (!parent) throw new NotFoundError("Parent category not found.");
          // Two levels only (category > subcategory).
          if (parent.parentId) throw new ConflictError("A subcategory can't have subcategories of its own.");
          if (id && parent.id === id) throw new ConflictError("A category can't be its own parent.");
        }
        const before = id ? await tx.category.findUnique({ where: { id }, include: { children: true } }) : null;
        if (id && !before) throw new NotFoundError("Category not found.");
        if (before && data.parentId && before.children.length) {
          throw new ConflictError("This category has subcategories, so it has to stay at the top level.");
        }
        const siblings = await tx.category.count({ where: { parentId: data.parentId } });
        const row = before
          ? await tx.category.update({ where: { id: before.id }, data })
          : await tx.category.create({ data: { ...data, sortOrder: siblings } });
        await audit(tx, {
          action: before ? "category.update" : "category.create",
          entityType: "category",
          entityId: row.id,
          summary: `${before ? "Updated" : "Added"} category ${row.name}`,
          ...(before ? changedFields(before, data) : { after: data }),
        });
        return row;
      }),
    "That name is already used at this level.",
  );
}

// ─────────────────────────────────────────────── Shared: turning things off and on

const TOGGLEABLE = {
  service: "service",
  category: "category",
  group: "group",
  slaPolicy: "slaPolicy",
} as const;
type Toggleable = keyof typeof TOGGLEABLE;

export async function setActive(actor: Actor, kind: Toggleable, raw: { id: string; isActive: boolean }) {
  const { id, isActive } = SetActiveInput.parse(raw);
  await mutate(actor, async (tx) => {
    // One delegate per kind; all have id, name and isActive.
    const model = tx[TOGGLEABLE[kind]] as unknown as {
      findUnique(a: { where: { id: string } }): Promise<{ id: string; name: string; isActive: boolean } | null>;
      update(a: { where: { id: string }; data: { isActive: boolean } }): Promise<unknown>;
    };
    const row = await model.findUnique({ where: { id } });
    if (!row) throw new NotFoundError();
    if (row.isActive === isActive) return unchanged();
    if (kind === "slaPolicy" && isActive) {
      const policy = await tx.slaPolicy.findUniqueOrThrow({ where: { id } });
      await assertNoOverlap(tx, policy.priority, policy.ticketTypes, id);
    }
    await model.update({ where: { id }, data: { isActive } });
    await audit(tx, {
      action: `${kind}.${isActive ? "reactivate" : "deactivate"}`,
      entityType: kind,
      entityId: id,
      summary: `${isActive ? "Turned on" : "Turned off"} ${row.name}`,
    });
  });
}

// ─────────────────────────────────────────────── Assignment groups

export async function listAssignmentGroups() {
  return db.group.findMany({
    where: { isAssignmentGroup: true },
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    include: {
      teamLead: { select: { id: true, name: true } },
      members: { include: { user: { select: { id: true, name: true, email: true } } } },
      _count: { select: { tickets: true } },
    },
  });
}

/** Registered Entra groups that could also work tickets. */
export function listOtherGroups() {
  return db.group.findMany({
    where: { isAssignmentGroup: false, isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, source: true },
  });
}

/** People who work tickets (for members, team leads, assignees). */
export function listAgents() {
  return db.user.findMany({
    // People only: not the SYSTEM users, nor the break-glass account (an emergency login, not a person).
    where: { isActive: true, kind: "ENTRA", roles: { hasSome: rolesWith("tickets.work") } },
    orderBy: { name: "asc" },
    select: { id: true, name: true, email: true },
  });
}

export async function saveAssignmentGroup(actor: Actor, raw: AssignmentGroupInput) {
  const input = AssignmentGroupInput.parse(raw);
  const { id, memberIds, ...fields } = input;
  return mutate(actor, async (tx) => {
    const before = id ? await tx.group.findUnique({ where: { id }, include: { members: true } }) : null;
    if (id && !before) throw new NotFoundError("Group not found.");
    const clash = await tx.group.findFirst({
      where: {
        name: { equals: fields.name, mode: "insensitive" },
        isAssignmentGroup: true,
        NOT: id ? { id } : undefined,
      },
    });
    if (clash) throw new ConflictError("Another assignment group already has that name.");
    // An Entra group keeps Entra's name and members; only IT Hub's own fields change.
    const data =
      before?.source === "ENTRA"
        ? {
            description: fields.description,
            teamLeadId: fields.teamLeadId,
            email: fields.email,
            isAssignmentGroup: true,
          }
        : { ...fields, isAssignmentGroup: true, source: "MANUAL" as const };
    const group = before
      ? await tx.group.update({ where: { id: before.id }, data })
      : await tx.group.create({ data: { ...fields, isAssignmentGroup: true, source: "MANUAL" } });
    // Manual groups: members are set here. Entra groups: members come from Entra's sync.
    if (group.source === "MANUAL") {
      const current = new Set((before?.members ?? []).map((m) => m.userId));
      const wanted = new Set(memberIds);
      const add = [...wanted].filter((u) => !current.has(u));
      const remove = [...current].filter((u) => !wanted.has(u));
      if (add.length) await tx.groupMember.createMany({ data: add.map((userId) => ({ groupId: group.id, userId })) });
      if (remove.length) await tx.groupMember.deleteMany({ where: { groupId: group.id, userId: { in: remove } } });
    }
    await audit(tx, {
      action: before ? "group.update" : "group.create",
      entityType: "group",
      entityId: group.id,
      summary: `${before ? "Updated" : "Added"} assignment group ${group.name}`,
      after: { ...data, memberIds: group.source === "MANUAL" ? memberIds : undefined },
    });
    return group;
  });
}

/** Lets a registered Entra group work tickets, or stops it. */
export async function setGroupAssignable(actor: Actor, raw: { id: string; isActive: boolean }) {
  const { id, isActive } = SetActiveInput.parse(raw);
  await mutate(actor, async (tx) => {
    const g = await tx.group.findUnique({ where: { id } });
    if (!g) throw new NotFoundError("Group not found.");
    if (g.isAssignmentGroup === isActive) return unchanged();
    await tx.group.update({ where: { id }, data: { isAssignmentGroup: isActive } });
    await audit(tx, {
      action: isActive ? "group.assignable" : "group.unassignable",
      entityType: "group",
      entityId: id,
      summary: `${g.name} ${isActive ? "now works tickets" : "no longer works tickets"}`,
    });
  });
}

// ─────────────────────────────────────────────── Priority matrix

export async function getPriorityMatrix(): Promise<Record<Level, Record<Level, Priority>>> {
  const rows = await db.priorityRule.findMany();
  const m = { HIGH: {}, MEDIUM: {}, LOW: {} } as Record<Level, Record<Level, Priority>>;
  for (const r of rows) m[r.impact][r.urgency] = r.priority;
  return m;
}

export async function savePriorityMatrix(actor: Actor, raw: PriorityMatrixInput) {
  const { rules } = PriorityMatrixInput.parse(raw);
  const seen = new Set(rules.map((r) => `${r.impact}/${r.urgency}`));
  if (seen.size !== 9) throw new ConflictError("Every impact and urgency pair needs exactly one priority.");
  await mutate(actor, async (tx) => {
    const before = await tx.priorityRule.findMany();
    const changed = rules.filter(
      (r) => before.find((b) => b.impact === r.impact && b.urgency === r.urgency)?.priority !== r.priority,
    );
    if (!changed.length) return unchanged();
    for (const r of changed) {
      await tx.priorityRule.upsert({
        where: { impact_urgency: { impact: r.impact, urgency: r.urgency } },
        create: r,
        update: { priority: r.priority },
      });
    }
    await audit(tx, {
      action: "priority_matrix.update",
      entityType: "priority_matrix",
      summary: `Changed ${changed.length} cell${changed.length === 1 ? "" : "s"} of the priority matrix`,
      before: before.filter((b) => changed.some((c) => c.impact === b.impact && c.urgency === b.urgency)),
      after: changed,
    });
  });
}

// ─────────────────────────────────────────────── SLA policies

export function listSlaPolicies() {
  return db.slaPolicy.findMany({
    orderBy: [{ isActive: "desc" }, { priority: "asc" }, { name: "asc" }],
    include: { calendar: { select: { id: true, name: true } } },
  });
}

/** Each priority and record type has at most one active policy, so a ticket's policy is clear. */
async function assertNoOverlap(tx: Tx, priority: Priority, types: TicketType[], exceptId?: string) {
  const other = await tx.slaPolicy.findFirst({
    where: { isActive: true, priority, ticketTypes: { hasSome: types }, NOT: exceptId ? { id: exceptId } : undefined },
  });
  if (other) throw new ConflictError(`"${other.name}" already covers ${priority} for the same record type.`);
}

export async function saveSlaPolicy(actor: Actor, raw: SlaPolicyInput) {
  const input = SlaPolicyInput.parse(raw);
  const { id, ...data } = input;
  return mutate(actor, async (tx) => {
    const before = id ? await tx.slaPolicy.findUnique({ where: { id } }) : null;
    if (id && !before) throw new NotFoundError("Policy not found.");
    if (!(await tx.calendar.findUnique({ where: { id: data.calendarId } })))
      throw new NotFoundError("Calendar not found.");
    if (!before || before.isActive) await assertNoOverlap(tx, data.priority, data.ticketTypes, id);
    const row = before
      ? await tx.slaPolicy.update({ where: { id: before.id }, data })
      : await tx.slaPolicy.create({ data });
    await audit(tx, {
      action: before ? "sla_policy.update" : "sla_policy.create",
      entityType: "sla_policy",
      entityId: row.id,
      summary: `${before ? "Updated" : "Added"} SLA policy ${row.name}`,
      ...(before ? changedFields(before, data) : { after: data }),
    });
    return row;
  });
}

// ─────────────────────────────────────────────── Calendars and holidays

export function listCalendars() {
  return db.calendar.findMany({
    orderBy: { name: "asc" },
    include: {
      hours: { orderBy: [{ weekday: "asc" }, { startMinute: "asc" }] },
      holidays: { orderBy: { date: "asc" } },
      _count: { select: { slaPolicies: true, sites: true, seasonalPeriods: true } },
    },
  });
}

export async function saveCalendar(actor: Actor, raw: CalendarInput) {
  const input = CalendarInput.parse(raw);
  const { id, hours, ...data } = input;
  return uniqueOr(
    () =>
      mutate(actor, async (tx) => {
        const before = id ? await tx.calendar.findUnique({ where: { id }, include: { hours: true } }) : null;
        if (id && !before) throw new NotFoundError("Calendar not found.");
        const cal = before
          ? await tx.calendar.update({ where: { id: before.id }, data })
          : await tx.calendar.create({ data });
        await tx.calendarHours.deleteMany({ where: { calendarId: cal.id } });
        if (!data.is24x7 && hours.length) {
          await tx.calendarHours.createMany({ data: hours.map((h) => ({ ...h, calendarId: cal.id })) });
        }
        await audit(tx, {
          action: before ? "calendar.update" : "calendar.create",
          entityType: "calendar",
          entityId: cal.id,
          summary: `${before ? "Updated" : "Added"} calendar ${cal.name}`,
          before: before
            ? {
                ...before,
                hours: before.hours.map(({ weekday, startMinute, endMinute }) => ({ weekday, startMinute, endMinute })),
              }
            : undefined,
          after: { ...data, hours },
        });
        return cal;
      }),
    "Another calendar already has that name.",
  );
}

export async function deleteCalendar(actor: Actor, id: string) {
  await mutate(actor, async (tx) => {
    const cal = await tx.calendar.findUnique({
      where: { id },
      include: { _count: { select: { slaPolicies: true, sites: true, seasonalPeriods: true } } },
    });
    if (!cal) throw new NotFoundError("Calendar not found.");
    const uses = cal._count.slaPolicies + cal._count.sites + cal._count.seasonalPeriods;
    if (uses) throw new ConflictError("SLA policies, sites or seasonal periods still use this calendar.");
    await tx.calendar.delete({ where: { id } });
    await audit(tx, {
      action: "calendar.delete",
      entityType: "calendar",
      entityId: id,
      summary: `Deleted calendar ${cal.name}`,
    });
  });
}

const dateOnly = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/** This year's and next year's dates for every repeating holiday (idempotent). */
export async function fillHolidayDates(tx: Tx, now = new Date(), calendarId?: string): Promise<number> {
  const year = now.getUTCFullYear();
  const rows = await tx.calendarHoliday.findMany({
    where: { rule: { not: Prisma.DbNull }, ...(calendarId ? { calendarId } : {}) },
    distinct: ["calendarId", "name"],
  });
  let added = 0;
  for (const h of rows) {
    const rule = HolidayRule.safeParse(h.rule);
    if (!rule.success) continue;
    for (const y of [year, year + 1]) {
      const date = dateOnly(holidayDate(rule.data, y));
      const exists = await tx.calendarHoliday.findUnique({
        where: { calendarId_date: { calendarId: h.calendarId, date } },
      });
      if (!exists) {
        await tx.calendarHoliday.create({ data: { calendarId: h.calendarId, name: h.name, date, rule: rule.data } });
        added++;
      }
    }
  }
  return added;
}

/** The yearly job (and Admin → Calendars on open): next year's dates for repeating holidays. */
export async function refreshHolidayDates(now = new Date()): Promise<number> {
  return mutate(systemActor(), async (tx) => {
    const added = await fillHolidayDates(tx, now);
    if (!added) {
      unchanged();
      return 0;
    }
    await audit(tx, {
      action: "calendar.holidays.fill",
      entityType: "calendar",
      summary: `Added ${added} holiday date${added === 1 ? "" : "s"} from repeating holidays`,
    });
    return added;
  });
}

export async function addHoliday(actor: Actor, raw: HolidayInput, now = new Date()) {
  const input = HolidayInput.parse(raw);
  await mutate(actor, async (tx) => {
    const cal = await tx.calendar.findUnique({ where: { id: input.calendarId } });
    if (!cal) throw new NotFoundError("Calendar not found.");
    if (input.rule) {
      if (await tx.calendarHoliday.findFirst({ where: { calendarId: cal.id, name: input.name } })) {
        throw new ConflictError(`"${input.name}" is already on this calendar.`);
      }
      const year = now.getUTCFullYear();
      for (const y of [year, year + 1]) {
        const date = dateOnly(holidayDate(input.rule, y));
        await tx.calendarHoliday.upsert({
          where: { calendarId_date: { calendarId: cal.id, date } },
          create: { calendarId: cal.id, name: input.name, date, rule: input.rule },
          update: { name: input.name, rule: input.rule },
        });
      }
    } else {
      await uniqueOr(
        () =>
          tx.calendarHoliday.create({ data: { calendarId: cal.id, name: input.name, date: dateOnly(input.date!) } }),
        "That date is already a holiday on this calendar.",
      );
    }
    await audit(tx, {
      action: "calendar.holiday.add",
      entityType: "calendar",
      entityId: cal.id,
      summary: `Added holiday ${input.name} (${input.rule ? describeRule(input.rule) : input.date}) to ${cal.name}`,
      after: input,
    });
  });
}

/** Removes a one-off holiday (with its date), or every date of a repeating one (by name). */
export async function removeHoliday(actor: Actor, raw: { calendarId: string; name: string; date?: string }) {
  await mutate(actor, async (tx) => {
    const where = raw.date
      ? { calendarId: raw.calendarId, date: dateOnly(raw.date) }
      : { calendarId: raw.calendarId, name: raw.name };
    const { count } = await tx.calendarHoliday.deleteMany({ where });
    if (!count) return unchanged();
    await audit(tx, {
      action: "calendar.holiday.remove",
      entityType: "calendar",
      entityId: raw.calendarId,
      summary: `Removed holiday ${raw.name}${raw.date ? ` (${raw.date})` : ""}`,
    });
  });
}

// ─────────────────────────────────────────────── Seasonal periods (harvest)

export function listSeasonalPeriods() {
  return db.seasonalPeriod.findMany({
    orderBy: { startsOn: "asc" },
    include: { overrideCalendar: { select: { id: true, name: true } }, divisions: { include: { division: true } } },
  });
}

export async function saveSeasonalPeriod(actor: Actor, raw: SeasonalPeriodInput) {
  const input = SeasonalPeriodInput.parse(raw);
  const { id, divisionIds, startsOn, endsOn, ...rest } = input;
  if (!input.repeatsYearly && startsOn > endsOn) throw new ConflictError("The period has to end after it starts.");
  const data = {
    ...rest,
    raiseImpactTo: rest.raiseImpactTo ?? null,
    startsOn: dateOnly(startsOn),
    endsOn: dateOnly(endsOn),
  };
  return mutate(actor, async (tx) => {
    const before = id ? await tx.seasonalPeriod.findUnique({ where: { id } }) : null;
    if (id && !before) throw new NotFoundError("Period not found.");
    const row = before
      ? await tx.seasonalPeriod.update({ where: { id: before.id }, data })
      : await tx.seasonalPeriod.create({ data });
    await tx.seasonalPeriodDivision.deleteMany({ where: { periodId: row.id } });
    if (divisionIds.length) {
      await tx.seasonalPeriodDivision.createMany({
        data: divisionIds.map((divisionId) => ({ periodId: row.id, divisionId })),
      });
    }
    await audit(tx, {
      action: before ? "seasonal_period.update" : "seasonal_period.create",
      entityType: "seasonal_period",
      entityId: row.id,
      summary: `${before ? "Updated" : "Added"} seasonal period ${row.name}`,
      after: input,
    });
    return row;
  });
}

export async function deleteSeasonalPeriod(actor: Actor, id: string) {
  await mutate(actor, async (tx) => {
    const p = await tx.seasonalPeriod.findUnique({ where: { id } });
    if (!p) throw new NotFoundError("Period not found.");
    await tx.seasonalPeriod.delete({ where: { id } });
    await audit(tx, {
      action: "seasonal_period.delete",
      entityType: "seasonal_period",
      entityId: id,
      summary: `Deleted seasonal period ${p.name}`,
    });
  });
}

// ─────────────────────────────────────────────── Canned responses and macros

/** Shared ones, plus the actor's own. */
export function listCannedResponses(actor: Actor) {
  return db.cannedResponse.findMany({
    where: { OR: [{ isShared: true }, { ownerId: actor.userId }] },
    orderBy: [{ usageCount: "desc" }, { title: "asc" }],
    include: { owner: { select: { id: true, name: true } }, group: { select: { id: true, name: true } } },
  });
}

/** Admins manage shared responses; agents their own. */
function assertCanEdit(actor: Actor, row: { isShared: boolean; ownerId: string | null } | null, wantShared: boolean) {
  const configure = can(actor, "servicedesk.configure");
  if (!can(actor, "tickets.work") && !configure) throw new ForbiddenError();
  if (wantShared && !configure) throw new ForbiddenError("Only Admins can share canned responses with everyone.");
  if (row && (row.isShared ? !configure : row.ownerId !== actor.userId)) throw new ForbiddenError();
}

export async function saveCannedResponse(actor: Actor, raw: CannedResponseInput) {
  const input = CannedResponseInput.parse(raw);
  const { id, ...rest } = input;
  const data = { ...rest, bodyHtml: sanitizeHtml(rest.bodyHtml), actions: rest.actions as Prisma.InputJsonValue };
  return mutate(actor, async (tx) => {
    const before = id ? await tx.cannedResponse.findUnique({ where: { id } }) : null;
    if (id && !before) throw new NotFoundError("Canned response not found.");
    assertCanEdit(actor, before, data.isShared);
    if (data.shortcut) {
      const clash = await tx.cannedResponse.findFirst({
        where: {
          shortcut: data.shortcut,
          OR: [{ isShared: true }, { ownerId: actor.userId }],
          NOT: id ? { id } : undefined,
        },
      });
      if (clash) throw new ConflictError(`"/${data.shortcut}" is already used by "${clash.title}".`);
    }
    const row = before
      ? await tx.cannedResponse.update({ where: { id: before.id }, data })
      : await tx.cannedResponse.create({ data: { ...data, ownerId: actor.userId } });
    await audit(tx, {
      action: before ? "canned_response.update" : "canned_response.create",
      entityType: "canned_response",
      entityId: row.id,
      summary: `${before ? "Updated" : "Added"} canned response "${row.title}"`,
      after: { title: row.title, shortcut: row.shortcut, isShared: row.isShared, actions: input.actions },
    });
    return row;
  });
}

export async function deleteCannedResponse(actor: Actor, id: string) {
  await mutate(actor, async (tx) => {
    const row = await tx.cannedResponse.findUnique({ where: { id } });
    if (!row) throw new NotFoundError("Canned response not found.");
    assertCanEdit(actor, row, false);
    await tx.cannedResponse.delete({ where: { id } });
    await audit(tx, {
      action: "canned_response.delete",
      entityType: "canned_response",
      entityId: id,
      summary: `Deleted canned response "${row.title}"`,
    });
  });
}
