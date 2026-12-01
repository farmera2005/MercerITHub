import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import { db } from "@/server/db";

beforeEach(async () => {
  await resetDb();
});

describe("service desk starting setup (bootstrap)", () => {
  it("creates the spec's priority matrix, SLA policies, calendars, services, categories and group", async () => {
    await bootstrap();
    const rules = await db.priorityRule.findMany();
    expect(rules).toHaveLength(9);
    const p = (impact: string, urgency: string) =>
      rules.find((r) => r.impact === impact && r.urgency === urgency)?.priority;
    expect([p("HIGH", "HIGH"), p("MEDIUM", "MEDIUM"), p("LOW", "LOW"), p("LOW", "HIGH")]).toEqual([
      "P1",
      "P3",
      "P5",
      "P3",
    ]);

    const policies = await db.slaPolicy.findMany({ include: { calendar: true }, orderBy: { priority: "asc" } });
    expect(policies.map((x) => [x.priority, x.responseMinutes, x.resolutionMinutes, x.calendar.name])).toEqual([
      ["P1", 15, 240, "24x7"],
      ["P2", 60, 480, "Business hours"],
      ["P3", 240, 1620, "Business hours"],
      ["P4", 540, 2700, "Business hours"],
      ["P5", 1080, null, "Business hours"],
    ]);
    const business = await db.calendar.findUniqueOrThrow({
      where: { name: "Business hours" },
      include: { hours: true, holidays: true },
    });
    expect(business.timezone).toBe("America/New_York");
    expect(business.hours.map((h) => [h.weekday, h.startMinute, h.endMinute]).sort()).toEqual(
      [1, 2, 3, 4, 5].map((d) => [d, 480, 1020]),
    );
    expect(business.holidays).toEqual([]); // decision 32
    expect(await db.seasonalPeriod.count()).toBe(0); // decision 31

    expect((await db.service.findMany()).map((s) => s.name)).toEqual(expect.arrayContaining(["AgVantage", "Printers"]));
    const hardware = await db.category.findFirstOrThrow({
      where: { name: "Hardware", parentId: null },
      include: { children: true },
    });
    expect(hardware.children.length).toBeGreaterThan(0);
    expect(await db.group.findFirst({ where: { name: "Service Desk", isAssignmentGroup: true } })).not.toBeNull();
  });

  it("runs on every deploy without duplicating, and respects what Admins removed", async () => {
    await bootstrap();
    const counts = async () => ({
      policies: await db.slaPolicy.count(),
      categories: await db.category.count(),
      services: await db.service.count(),
      calendars: await db.calendar.count(),
    });
    const before = await counts();
    const other = await db.category.findFirstOrThrow({ where: { name: "Other" } });
    await db.category.delete({ where: { id: other.id } });
    await db.priorityRule.delete({ where: { impact_urgency: { impact: "LOW", urgency: "LOW" } } });

    await bootstrap();
    expect(await counts()).toEqual({ ...before, categories: before.categories - 1 });
    expect(await db.priorityRule.count()).toBe(9); // the matrix is always complete
  });

  it("numbers tickets per type from 1", async () => {
    await bootstrap();
    const requester = await db.user.create({ data: { email: "kim@example.com", name: "Kim" } });
    const make = (type: "INCIDENT" | "SERVICE_REQUEST") =>
      db.ticket.create({
        data: {
          type,
          number: 0,
          title: "x",
          descriptionHtml: "",
          descriptionText: "",
          status: "NEW",
          channel: "PORTAL",
          requesterId: requester.id,
          priority: "P4",
        },
      });
    expect([
      (await make("INCIDENT")).number,
      (await make("INCIDENT")).number,
      (await make("SERVICE_REQUEST")).number,
    ]).toEqual([1, 2, 1]);
  });
});
