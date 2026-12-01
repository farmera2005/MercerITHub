/**
 * Business-time arithmetic for SLA clocks (PLAN.md §10.2). Pure: no database, no clock.
 *
 * A calendar has working spans per weekday in its own time zone, and holidays. A seasonal period
 * can swap in another calendar for its dates. A 24x7 calendar counts real elapsed time (so a
 * daylight-saving night is 23 or 25 hours, as the clock on the wall says).
 */

export interface Span {
  /** Minutes after local midnight. */
  start: number;
  end: number;
}

export interface CalendarData {
  timezone: string;
  is24x7: boolean;
  hours: Array<{ weekday: number; startMinute: number; endMinute: number }>;
  /** Days off, YYYY-MM-DD in the calendar's time zone. */
  holidays: Iterable<string>;
}

export interface Schedule {
  timezone: string;
  is24x7: boolean;
  /** Working spans on a local date (YYYY-MM-DD), sorted; empty on days off. */
  spansOn(date: string): Span[];
}

/**
 * The schedule for a calendar. `override(date)` may return another calendar for a date (a
 * seasonal period); its hours and holidays then apply that day.
 */
export function scheduleFor(cal: CalendarData, override?: (date: string) => CalendarData | null): Schedule {
  const prepared = new Map<CalendarData, { byWeekday: Span[][]; holidays: Set<string> }>();
  const prep = (c: CalendarData) => {
    let p = prepared.get(c);
    if (!p) {
      const byWeekday: Span[][] = Array.from({ length: 7 }, () => []);
      for (const h of c.hours) byWeekday[h.weekday]!.push({ start: h.startMinute, end: h.endMinute });
      for (const d of byWeekday) d.sort((a, b) => a.start - b.start);
      p = { byWeekday, holidays: new Set(c.holidays) };
      prepared.set(c, p);
    }
    return p;
  };
  return {
    timezone: cal.timezone,
    is24x7: cal.is24x7,
    spansOn(date) {
      const c = override?.(date) ?? cal;
      if (c.is24x7) return [{ start: 0, end: 1440 }];
      const p = prep(c);
      if (p.holidays.has(date)) return [];
      return p.byWeekday[weekdayOf(date)]!;
    },
  };
}

// ─────────────────────────────────────────────── Time zones (Intl only; no library)

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

function wallClock(instant: number, tz: string) {
  const parts: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(instant))) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  return parts as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Local time minus UTC, in ms, at an instant. */
function offsetAt(instant: number, tz: string): number {
  const w = wallClock(instant, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The local date (YYYY-MM-DD) and minute of the day (with fractions) of an instant. */
export function localParts(instant: Date, tz: string): { date: string; minute: number } {
  const t = instant.getTime();
  const w = wallClock(t, tz);
  const ms = t - Math.floor(t / 1000) * 1000;
  return {
    date: `${w.year}-${pad(w.month)}-${pad(w.day)}`,
    minute: w.hour * 60 + w.minute + (w.second + ms / 1000) / 60,
  };
}

/** The instant a local date and minute of the day happen in a time zone. */
export function zonedInstant(date: string, minute: number, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d) + Math.round(minute * 60_000);
  const first = offsetAt(wall, tz);
  let t = wall - first;
  const second = offsetAt(t, tz);
  if (second !== first) t = wall - second;
  return new Date(t);
}

export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function nextDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

// ─────────────────────────────────────────────── The arithmetic

const MAX_DAYS = 3660; // a target that needs more than ten years of calendar is a misconfiguration

/** The instant `minutes` of working time after `start`. */
export function addBusinessMinutes(s: Schedule, start: Date, minutes: number): Date {
  if (minutes <= 0) return new Date(start);
  if (s.is24x7) return new Date(start.getTime() + minutes * 60_000);
  let { date, minute } = localParts(start, s.timezone);
  let remaining = minutes;
  for (let i = 0; i < MAX_DAYS; i++) {
    for (const span of s.spansOn(date)) {
      const from = Math.max(span.start, minute);
      if (from >= span.end) continue;
      const available = span.end - from;
      if (remaining <= available) return zonedInstant(date, from + remaining, s.timezone);
      remaining -= available;
    }
    date = nextDate(date);
    minute = 0;
  }
  throw new Error("The calendar has no working time in the next ten years.");
}

/** Working minutes between two instants (0 if `to` isn't after `from`). */
export function businessMinutesBetween(s: Schedule, from: Date, to: Date): number {
  if (to <= from) return 0;
  if (s.is24x7) return (to.getTime() - from.getTime()) / 60_000;
  const a = localParts(from, s.timezone);
  const b = localParts(to, s.timezone);
  let total = 0;
  let date = a.date;
  for (let i = 0; i < MAX_DAYS; i++) {
    const lo = date === a.date ? a.minute : 0;
    const hi = date === b.date ? b.minute : 1440;
    for (const span of s.spansOn(date)) {
      const start = Math.max(span.start, lo);
      const end = Math.min(span.end, hi);
      if (end > start) total += end - start;
    }
    if (date === b.date) return total;
    date = nextDate(date);
  }
  return total;
}

/** Is `at` inside working time? (Breach alerts can wait for the morning; warnings say "at 8:00".) */
export function isWorkingTime(s: Schedule, at: Date): boolean {
  if (s.is24x7) return true;
  const { date, minute } = localParts(at, s.timezone);
  return s.spansOn(date).some((span) => minute >= span.start && minute < span.end);
}
