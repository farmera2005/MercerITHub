import { describe, expect, it } from "vitest";
import {
  addBusinessMinutes,
  businessMinutesBetween,
  isWorkingTime,
  localParts,
  scheduleFor,
  zonedInstant,
  type CalendarData,
} from "./business-time";

const TZ = "America/New_York";
// Decision 30: Monday to Friday, 8:00 to 17:00 Eastern.
const business: CalendarData = {
  timezone: TZ,
  is24x7: false,
  hours: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMinute: 480, endMinute: 1020 })),
  holidays: [],
};
const allDay: CalendarData = { timezone: TZ, is24x7: true, hours: [], holidays: [] };

/** A wall-clock time in New York. */
const ny = (date: string, time: string) => {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return zonedInstant(date, h * 60 + m, TZ);
};
const fmt = (d: Date) => {
  const p = localParts(d, TZ);
  const m = Math.round(p.minute);
  return `${p.date} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

describe("time zones", () => {
  it("knows New York's offset on both sides of daylight saving", () => {
    expect(ny("2026-01-15", "09:00").toISOString()).toBe("2026-01-15T14:00:00.000Z"); // EST, UTC-5
    expect(ny("2026-07-15", "09:00").toISOString()).toBe("2026-07-15T13:00:00.000Z"); // EDT, UTC-4
    expect(fmt(new Date("2026-03-09T13:30:00Z"))).toBe("2026-03-09 09:30");
  });
});

describe("adding business time", () => {
  const s = scheduleFor(business);

  it("stays within the day when it fits", () => {
    expect(fmt(addBusinessMinutes(s, ny("2026-12-07", "09:00"), 60))).toBe("2026-12-07 10:00"); // Monday
  });

  it("carries over the night and the weekend", () => {
    expect(fmt(addBusinessMinutes(s, ny("2026-12-11", "16:30"), 60))).toBe("2026-12-14 08:30"); // Fri → Mon
    expect(fmt(addBusinessMinutes(s, ny("2026-12-07", "16:00"), 120))).toBe("2026-12-08 09:00");
  });

  it("starts the clock at opening time when the ticket arrives outside hours", () => {
    expect(fmt(addBusinessMinutes(s, ny("2026-12-07", "06:00"), 30))).toBe("2026-12-07 08:30");
    expect(fmt(addBusinessMinutes(s, ny("2026-12-12", "11:00"), 15))).toBe("2026-12-14 08:15"); // Saturday
    expect(fmt(addBusinessMinutes(s, ny("2026-12-07", "18:00"), 60))).toBe("2026-12-08 09:00");
  });

  it("gives the spec's targets their meaning: P3 resolves in 3 business days (1620 min)", () => {
    expect(fmt(addBusinessMinutes(s, ny("2026-12-07", "09:00"), 1620))).toBe("2026-12-10 09:00"); // Mon → Thu
    expect(fmt(addBusinessMinutes(s, ny("2026-12-09", "15:00"), 1620))).toBe("2026-12-14 15:00"); // Wed → Mon
  });

  it("skips holidays", () => {
    const withHoliday = scheduleFor({ ...business, holidays: ["2026-12-25"] }); // a Friday
    expect(fmt(addBusinessMinutes(withHoliday, ny("2026-12-24", "16:00"), 120))).toBe("2026-12-28 09:00");
  });

  it("crosses the spring-forward weekend at the right hour", () => {
    // 2026-03-08 is the Sunday clocks go forward in the US.
    const due = addBusinessMinutes(s, ny("2026-03-06", "16:00"), 120);
    expect(fmt(due)).toBe("2026-03-09 09:00");
    expect(due.toISOString()).toBe("2026-03-09T13:00:00.000Z");
  });

  it("24x7 counts real elapsed time, also across daylight saving", () => {
    const s247 = scheduleFor(allDay);
    const start = ny("2026-03-07", "23:00"); // EST
    expect(addBusinessMinutes(s247, start, 240).getTime() - start.getTime()).toBe(240 * 60_000);
    expect(fmt(addBusinessMinutes(s247, start, 240))).toBe("2026-03-08 04:00"); // the night lost an hour
  });

  it("uses a seasonal calendar on the days it covers", () => {
    const harvest: CalendarData = {
      timezone: TZ,
      is24x7: false,
      hours: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 420, endMinute: 1140 })), // Mon–Sat 7–19
      holidays: [],
    };
    const inSeason = (d: string) => (d >= "2026-09-15" && d <= "2026-11-30" ? harvest : null);
    const seasonal = scheduleFor(business, inSeason);
    // Friday 18:00 + 60 min: still working until 19:00 in harvest, then Saturday 7:00.
    expect(fmt(addBusinessMinutes(seasonal, ny("2026-10-02", "18:00"), 120))).toBe("2026-10-03 08:00");
    // Outside the season, the usual hours.
    expect(fmt(addBusinessMinutes(seasonal, ny("2026-12-04", "18:00"), 120))).toBe("2026-12-07 10:00");
  });

  it("supports split days (a lunch break)", () => {
    const split = scheduleFor({
      timezone: TZ,
      is24x7: false,
      hours: [
        { weekday: 1, startMinute: 480, endMinute: 720 },
        { weekday: 1, startMinute: 780, endMinute: 1020 },
      ],
      holidays: [],
    });
    expect(fmt(addBusinessMinutes(split, ny("2026-12-07", "11:30"), 60))).toBe("2026-12-07 13:30");
  });

  it("refuses a calendar with no working time at all", () => {
    expect(() => addBusinessMinutes(scheduleFor({ ...business, hours: [] }), ny("2026-12-07", "09:00"), 1)).toThrow(
      /no working time/,
    );
  });
});

describe("measuring business time", () => {
  const s = scheduleFor(business);

  it("counts only working minutes", () => {
    expect(businessMinutesBetween(s, ny("2026-12-11", "16:00"), ny("2026-12-14", "09:00"))).toBe(120); // Fri → Mon
    expect(businessMinutesBetween(s, ny("2026-12-07", "09:00"), ny("2026-12-07", "09:45"))).toBe(45);
    expect(businessMinutesBetween(s, ny("2026-12-12", "09:00"), ny("2026-12-13", "17:00"))).toBe(0); // weekend
    expect(businessMinutesBetween(s, ny("2026-12-07", "10:00"), ny("2026-12-07", "09:00"))).toBe(0);
  });

  it("agrees with adding", () => {
    const start = ny("2026-12-03", "14:20");
    for (const minutes of [1, 59, 540, 1000, 2700]) {
      expect(Math.round(businessMinutesBetween(s, start, addBusinessMinutes(s, start, minutes)))).toBe(minutes);
    }
  });

  it("says whether a moment is working time", () => {
    expect(isWorkingTime(s, ny("2026-12-07", "08:00"))).toBe(true);
    expect(isWorkingTime(s, ny("2026-12-07", "17:00"))).toBe(false);
    expect(isWorkingTime(s, ny("2026-12-12", "10:00"))).toBe(false);
    expect(isWorkingTime(scheduleFor(allDay), ny("2026-12-12", "03:00"))).toBe(true);
  });
});
