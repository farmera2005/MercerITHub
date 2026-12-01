import { describe, expect, it } from "vitest";
import { describeRule, holidayDate } from "./holidays";

describe("repeating holidays", () => {
  it("fixed dates, moved off weekends unless told not to", () => {
    expect(holidayDate({ month: 7, day: 4, observed: true }, 2026)).toBe("2026-07-03"); // Saturday → Friday
    expect(holidayDate({ month: 7, day: 4, observed: true }, 2027)).toBe("2027-07-05"); // Sunday → Monday
    expect(holidayDate({ month: 7, day: 4, observed: true }, 2028)).toBe("2028-07-04"); // Tuesday
    expect(holidayDate({ month: 12, day: 26, observed: false }, 2026)).toBe("2026-12-26");
  });

  it("the nth or last weekday of a month, with an offset", () => {
    const thanksgiving = { month: 11, weekday: 4, nth: 4 as const, offsetDays: 0 };
    expect(holidayDate(thanksgiving, 2026)).toBe("2026-11-26");
    expect(holidayDate(thanksgiving, 2027)).toBe("2027-11-25");
    expect(holidayDate({ ...thanksgiving, offsetDays: 1 }, 2026)).toBe("2026-11-27"); // the Friday after
    expect(holidayDate({ month: 5, weekday: 1, nth: -1, offsetDays: 0 }, 2026)).toBe("2026-05-25"); // Memorial Day
    expect(holidayDate({ month: 9, weekday: 1, nth: 1, offsetDays: 0 }, 2027)).toBe("2027-09-06"); // Labor Day
  });

  it("clamps a day the month doesn't have", () => {
    expect(holidayDate({ month: 2, day: 29, observed: false }, 2027)).toBe("2027-02-28");
  });

  it("describes rules in words", () => {
    expect(describeRule({ month: 7, day: 4, observed: true })).toBe("July 4 (moved off weekends)");
    expect(describeRule({ month: 11, weekday: 4, nth: 4, offsetDays: 1 })).toBe(
      "Fourth Thursday of November, plus 1 day",
    );
    expect(describeRule({ month: 5, weekday: 1, nth: -1, offsetDays: 0 })).toBe("Last Monday of May");
  });
});
