import { describe, expect, it } from "vitest";
import { businessToday, formatBytes, formatDay, isoDay } from "./format";

describe("format", () => {
  it("formats DATE columns without shifting the day", () => {
    expect(formatDay(new Date("2026-01-15T00:00:00Z"))).toBe("Jan 15, 2026");
    expect(isoDay(new Date("2026-01-15T00:00:00Z"))).toBe("2026-01-15");
  });

  it("gives today's date in the business time zone", () => {
    // 02:00 UTC on Dec 1 is still Nov 30 in New York.
    expect(businessToday(new Date("2026-12-01T02:00:00Z"))).toBe("2026-11-30");
  });

  it("formats sizes", () => {
    expect(formatBytes(12)).toBe("12 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(50 * 1024 * 1024)).toBe("50 MB");
  });
});
