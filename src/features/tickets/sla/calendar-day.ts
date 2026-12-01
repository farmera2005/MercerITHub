/** What "one business day" means on a calendar: its longest working day, in minutes (24x7: 1440). */
export function calendarDayMinutes(c: {
  is24x7: boolean;
  hours: Array<{ weekday: number; startMinute: number; endMinute: number }>;
}): number {
  if (c.is24x7) return 1440;
  const perDay = new Map<number, number>();
  for (const h of c.hours) perDay.set(h.weekday, (perDay.get(h.weekday) ?? 0) + (h.endMinute - h.startMinute));
  return Math.max(0, ...perDay.values()) || 1440;
}
