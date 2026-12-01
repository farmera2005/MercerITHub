import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { testActor } from "../../../../tests/actors";
import { bootstrap } from "../../../../scripts/bootstrap";
import { principalKeysFor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { ConflictError, ForbiddenError } from "@/server/errors";
import {
  addHoliday,
  deleteCannedResponse,
  getPriorityMatrix,
  listCannedResponses,
  listCategoryTree,
  refreshHolidayDates,
  removeHoliday,
  saveAssignmentGroup,
  saveCalendar,
  saveCannedResponse,
  saveCategory,
  saveSeasonalPeriod,
  saveService,
  saveSlaPolicy,
  savePriorityMatrix,
  setActive,
} from "./config";

const admin = testActor(["ADMIN"]);

async function agentNamed(name: string): Promise<Actor> {
  const u = await db.user.create({ data: { email: `${name}@example.com`, name, roles: ["AGENT"] } });
  return {
    kind: "user",
    userId: u.id,
    displayName: name,
    roles: ["REQUESTER", "AGENT"],
    groupIds: [],
    principalKeys: principalKeysFor(["REQUESTER", "AGENT"], []),
  };
}

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
});

describe("services and categories", () => {
  it("adds and renames services, refuses duplicate names, and audits", async () => {
    const s = await saveService(admin, { name: "Scale house", isSiteSystem: true });
    await saveService(admin, { id: s.id, name: "Scale house software", isSiteSystem: true });
    await expect(saveService(admin, { name: "AgVantage" })).rejects.toBeInstanceOf(ConflictError);
    const events = await db.auditEvent.findMany({ where: { entityId: s.id }, orderBy: { occurredAt: "asc" } });
    expect(events.map((e) => e.action)).toEqual(["service.create", "service.update"]);
    expect(events[1]!.after).toEqual({ name: "Scale house software" }); // only what changed
  });

  it("keeps categories to two levels", async () => {
    const top = await saveCategory(admin, { name: "Telecom" });
    const sub = await saveCategory(admin, { name: "Desk phone", parentId: top.id });
    await expect(saveCategory(admin, { name: "Handset", parentId: sub.id })).rejects.toThrow(
      /can't have subcategories/,
    );
    await expect(
      saveCategory(admin, { id: top.id, name: "Telecom", parentId: (await listCategoryTree())[0]!.id }),
    ).rejects.toThrow(/stay at the top level/);
    const tree = await listCategoryTree();
    expect(tree.find((c) => c.name === "Telecom")!.children.map((c) => c.name)).toEqual(["Desk phone"]);
  });

  it("turns things off instead of deleting them", async () => {
    const svc = await db.service.findFirstOrThrow({ where: { name: "Printers" } });
    await setActive(admin, "service", { id: svc.id, isActive: false });
    await setActive(admin, "service", { id: svc.id, isActive: false }); // no change, no error
    expect((await db.service.findUniqueOrThrow({ where: { id: svc.id } })).isActive).toBe(false);
    expect(await db.auditEvent.count({ where: { action: "service.deactivate" } })).toBe(1);
  });
});

describe("priority matrix and SLA policies", () => {
  it("saves only the cells that changed", async () => {
    const m = await getPriorityMatrix();
    const rules = (["HIGH", "MEDIUM", "LOW"] as const).flatMap((impact) =>
      (["HIGH", "MEDIUM", "LOW"] as const).map((urgency) => ({ impact, urgency, priority: m[impact][urgency] })),
    );
    rules.find((r) => r.impact === "LOW" && r.urgency === "HIGH")!.priority = "P2";
    await savePriorityMatrix(admin, { rules });
    expect((await getPriorityMatrix()).LOW.HIGH).toBe("P2");
    const ev = await db.auditEvent.findFirstOrThrow({ where: { action: "priority_matrix.update" } });
    expect(ev.summary).toBe("Changed 1 cell of the priority matrix");
    await expect(savePriorityMatrix(admin, { rules: rules.slice(0, 8) })).rejects.toThrow();
  });

  it("allows one active policy per priority and record type", async () => {
    const cal = await db.calendar.findUniqueOrThrow({ where: { name: "Business hours" } });
    const base = {
      priority: "P3" as const,
      ticketTypes: ["INCIDENT" as const],
      responseMinutes: 60,
      resolutionMinutes: null,
      calendarId: cal.id,
    };
    await expect(saveSlaPolicy(admin, { name: "P3 fast", ...base })).rejects.toThrow(/already covers P3/);
    const p3 = await db.slaPolicy.findFirstOrThrow({ where: { priority: "P3" } });
    await setActive(admin, "slaPolicy", { id: p3.id, isActive: false });
    const fast = await saveSlaPolicy(admin, { name: "P3 fast", ...base });
    expect(fast.resolutionMinutes).toBeNull(); // best effort
    await expect(setActive(admin, "slaPolicy", { id: p3.id, isActive: true })).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("calendars, holidays and seasons", () => {
  it("saves working hours, and refuses a calendar with none unless it's 24x7", async () => {
    const cal = await saveCalendar(admin, {
      name: "Harvest hours",
      timezone: "America/New_York",
      hours: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 7 * 60, endMinute: 19 * 60 })),
    });
    expect(await db.calendarHours.count({ where: { calendarId: cal.id } })).toBe(6);
    await expect(saveCalendar(admin, { name: "Empty", timezone: "America/New_York", hours: [] })).rejects.toThrow();
    await expect(saveCalendar(admin, { name: "Bad zone", timezone: "Mars/Olympus", is24x7: true })).rejects.toThrow();
  });

  it("repeating holidays get this year's and next year's dates; removing takes them all", async () => {
    const cal = await db.calendar.findUniqueOrThrow({ where: { name: "Business hours" } });
    const now = new Date("2026-03-01T12:00:00Z");
    await addHoliday(
      admin,
      { calendarId: cal.id, name: "Independence Day", rule: { month: 7, day: 4, observed: true } },
      now,
    );
    await addHoliday(admin, { calendarId: cal.id, name: "Plant shutdown", date: "2026-08-14" }, now);
    const dates = async () =>
      (await db.calendarHoliday.findMany({ where: { calendarId: cal.id }, orderBy: { date: "asc" } })).map(
        (h) => `${h.name} ${h.date.toISOString().slice(0, 10)}`,
      );
    expect(await dates()).toEqual([
      "Independence Day 2026-07-03",
      "Plant shutdown 2026-08-14",
      "Independence Day 2027-07-05",
    ]);

    // The yearly job adds the next year once the year turns, and is idempotent.
    const nextYear = new Date("2027-01-02T00:00:00Z");
    expect(await refreshHolidayDates(nextYear)).toBe(1);
    expect(await refreshHolidayDates(nextYear)).toBe(0);
    expect(await db.auditEvent.count({ where: { action: "calendar.holidays.fill" } })).toBe(1);
    expect(await dates()).toContain("Independence Day 2028-07-04");

    await removeHoliday(admin, { calendarId: cal.id, name: "Independence Day" });
    expect(await dates()).toEqual(["Plant shutdown 2026-08-14"]);
  });

  it("seasonal periods hold their divisions and may span the new year", async () => {
    const grain = await db.division.findUniqueOrThrow({ where: { name: "Grain" } });
    const p = await saveSeasonalPeriod(admin, {
      name: "Winter wheat",
      startsOn: "2026-12-15",
      endsOn: "2026-01-10",
      repeatsYearly: true,
      raiseImpactTo: "HIGH",
      divisionIds: [grain.id],
    });
    expect(await db.seasonalPeriodDivision.count({ where: { periodId: p.id } })).toBe(1);
    await expect(
      saveSeasonalPeriod(admin, { name: "Bad", startsOn: "2026-12-15", endsOn: "2026-01-10", repeatsYearly: false }),
    ).rejects.toThrow(/end after it starts/);
  });
});

describe("assignment groups", () => {
  it("creates a manual group with a lead and members, and changes the members", async () => {
    const [kim, lee] = [await agentNamed("kim"), await agentNamed("lee")];
    const g = await saveAssignmentGroup(admin, {
      name: "Infrastructure",
      teamLeadId: kim.userId,
      memberIds: [kim.userId, lee.userId],
    });
    expect(await db.groupMember.count({ where: { groupId: g.id } })).toBe(2);
    await saveAssignmentGroup(admin, {
      id: g.id,
      name: "Infrastructure",
      teamLeadId: kim.userId,
      memberIds: [kim.userId],
    });
    expect((await db.groupMember.findMany({ where: { groupId: g.id } })).map((m) => m.userId)).toEqual([kim.userId]);
    await expect(saveAssignmentGroup(admin, { name: "service desk" })).rejects.toThrow(/already has that name/);
  });
});

describe("canned responses", () => {
  it("agents keep their own; only admins share; the HTML is sanitized", async () => {
    const kim = await agentNamed("kim");
    const lee = await agentNamed("lee");
    const mine = await saveCannedResponse(kim, {
      title: "Restart first",
      bodyHtml: '<p>Please restart.<img src=x onerror="alert(1)"></p>',
      shortcut: "restart",
      actions: [
        { field: "status", value: "PENDING" },
        { field: "pendingReason", value: "USER" },
      ],
    });
    expect(mine.bodyHtml).not.toContain("onerror");
    await expect(
      saveCannedResponse(kim, { title: "For all", bodyHtml: "<p>x</p>", isShared: true }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const shared = await saveCannedResponse(admin, {
      title: "Password reset",
      bodyHtml: "<p>Done.</p>",
      isShared: true,
      shortcut: "pw",
    });

    expect((await listCannedResponses(kim)).map((r) => r.title).sort()).toEqual(["Password reset", "Restart first"]);
    expect((await listCannedResponses(lee)).map((r) => r.title)).toEqual(["Password reset"]);
    await expect(deleteCannedResponse(lee, mine.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteCannedResponse(kim, shared.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveCannedResponse(kim, { title: "Clash", bodyHtml: "<p>x</p>", shortcut: "pw" })).rejects.toThrow(
      /already used/,
    );
    await deleteCannedResponse(kim, mine.id);
    expect(await db.cannedResponse.count()).toBe(1);
  });
});
