import { describe, expect, it } from "vitest";
import { PRIORITY_MATRIX } from "../defaults";
import { effectiveImpact, priorityFor, seasonalCalendarId, seasonCovers, type SeasonData } from "./seasons";

const harvest: SeasonData = {
  startsOn: "2026-09-15",
  endsOn: "2026-11-30",
  repeatsYearly: true,
  overrideCalendarId: "cal-harvest",
  raiseImpactTo: "HIGH",
  divisionIds: ["grain", "agronomy"],
};

describe("seasonal periods", () => {
  it("repeat every year by month and day", () => {
    expect(seasonCovers(harvest, "2026-10-01")).toBe(true);
    expect(seasonCovers(harvest, "2031-09-15")).toBe(true);
    expect(seasonCovers(harvest, "2026-12-01")).toBe(false);
  });

  it("may span New Year, or be one-off", () => {
    const winter = { ...harvest, startsOn: "2026-12-15", endsOn: "2027-01-10" };
    expect(seasonCovers(winter, "2026-12-31")).toBe(true);
    expect(seasonCovers(winter, "2029-01-05")).toBe(true);
    expect(seasonCovers(winter, "2027-02-01")).toBe(false);
    const once = { ...harvest, repeatsYearly: false };
    expect(seasonCovers(once, "2027-10-01")).toBe(false);
  });

  it("swap in their calendar for their divisions only (or for everyone if none are listed)", () => {
    expect(seasonalCalendarId([harvest], "2026-10-01", "grain")).toBe("cal-harvest");
    expect(seasonalCalendarId([harvest], "2026-10-01", "energy")).toBeNull();
    expect(seasonalCalendarId([harvest], "2026-10-01", null)).toBeNull();
    expect(seasonalCalendarId([{ ...harvest, divisionIds: [] }], "2026-10-01", null)).toBe("cal-harvest");
  });
});

describe("priority", () => {
  it("is impact × urgency from the matrix", () => {
    expect(priorityFor(PRIORITY_MATRIX, "HIGH", "HIGH")).toBe("P1");
    expect(priorityFor(PRIORITY_MATRIX, "MEDIUM", "LOW")).toBe("P4");
    expect(priorityFor(PRIORITY_MATRIX, "LOW", "LOW")).toBe("P5");
  });

  it("raises impact in season for harvest-critical and site systems at the season's divisions", () => {
    const ctx = { seasons: [harvest], date: "2026-10-01", divisionId: "grain" };
    const agvantage = { isHarvestCritical: true, isSiteSystem: false };
    expect(effectiveImpact("LOW", { ...ctx, service: agvantage })).toEqual({ impact: "HIGH", boosted: true });
    expect(effectiveImpact("LOW", { ...ctx, service: { isHarvestCritical: false, isSiteSystem: false } })).toEqual({
      impact: "LOW",
      boosted: false,
    });
    expect(effectiveImpact("LOW", { ...ctx, divisionId: "feed", service: agvantage })).toEqual({
      impact: "LOW",
      boosted: false,
    });
    expect(effectiveImpact("LOW", { ...ctx, date: "2026-12-10", service: agvantage }).boosted).toBe(false);
    expect(effectiveImpact("HIGH", { ...ctx, service: agvantage })).toEqual({ impact: "HIGH", boosted: false });
  });
});
