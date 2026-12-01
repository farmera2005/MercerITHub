import type { HolidayRule } from "../schemas";

/**
 * Repeating holidays (decision 32): the date a rule gives in a year, as YYYY-MM-DD. Calendars
 * store each year's dates (calendar_holidays); a yearly job and every save fill in this year
 * and next.
 */

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function holidayDate(rule: HolidayRule, year: number): string {
  if ("day" in rule) {
    let d = utc(year, rule.month, Math.min(rule.day, daysInMonth(year, rule.month)));
    if (rule.observed ?? true) {
      const wd = d.getUTCDay();
      if (wd === 6)
        d = addDays(d, -1); // Saturday → Friday
      else if (wd === 0) d = addDays(d, 1); // Sunday → Monday
    }
    return iso(d);
  }
  let d: Date;
  if (rule.nth === -1) {
    d = utc(year, rule.month, daysInMonth(year, rule.month));
    while (d.getUTCDay() !== rule.weekday) d = addDays(d, -1);
  } else {
    d = utc(year, rule.month, 1);
    while (d.getUTCDay() !== rule.weekday) d = addDays(d, 1);
    d = addDays(d, (rule.nth - 1) * 7);
  }
  return iso(addDays(d, rule.offsetDays ?? 0));
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const NTH = { 1: "first", 2: "second", 3: "third", 4: "fourth", [-1]: "last" } as Record<number, string>;

/** "July 4 (moved off weekends)", "Fourth Thursday of November, plus 1 day". */
export function describeRule(rule: HolidayRule): string {
  if ("day" in rule) {
    return `${MONTHS[rule.month - 1]} ${rule.day}${(rule.observed ?? true) ? " (moved off weekends)" : ""}`;
  }
  const base = `${NTH[rule.nth]} ${WEEKDAYS[rule.weekday]} of ${MONTHS[rule.month - 1]}`;
  const offset = rule.offsetDays ? `, plus ${rule.offsetDays} day${rule.offsetDays === 1 ? "" : "s"}` : "";
  return base.charAt(0).toUpperCase() + base.slice(1) + offset;
}

export { MONTHS, WEEKDAYS };
