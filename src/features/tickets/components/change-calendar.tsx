import Link from "next/link";
import { Ban, CalendarClock, Sprout, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { CHANGE_TYPE_LABELS, RISK_LABELS } from "../change-rules";
import type { ChangeCalendar } from "../service/change-config";
import { nextDate, zonedInstant } from "../sla/business-time";
import { STATUS_LABELS } from "../state-machines";

/**
 * Changes → Calendar (PLAN.md §13.1 I): a month or a week of changes, blackout windows and seasons.
 * Server component; days are the business time zone's.
 */

type Item = { start: Date | string; end: Date | string };
const inDay = (x: Item, day: { start: Date; end: Date }) => new Date(x.start) < day.end && day.start < new Date(x.end);

const STATUS_TONE: Record<string, string> = {
  ASSESSMENT: "border-dashed border-muted-foreground/50 bg-muted/40",
  AWAITING_APPROVAL: "border-dashed border-warning/60 bg-warning-muted/40",
  SCHEDULED: "border-primary/40 bg-primary/10",
  IMPLEMENTING: "border-primary bg-primary/20",
  REVIEW: "border-primary/40 bg-primary/5",
  CLOSED: "border-info/40 bg-info-muted/40",
  FAILED: "border-danger/50 bg-danger-muted/40",
  BACKED_OUT: "border-danger/50 bg-danger-muted/40",
};

export function ChangeCalendarView({
  cal,
  days,
  month,
  view,
  today,
  tz,
}: {
  cal: ChangeCalendar;
  /** The local dates shown (whole weeks, Sunday first). */
  days: string[];
  /** "2027-01": days outside it are dimmed (month view). */
  month?: string;
  view: "month" | "week";
  today: string;
  tz: string;
}) {
  const time = new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone: tz });
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
  const spans = days.map((d) => ({
    date: d,
    start: zonedInstant(d, 0, tz),
    end: zonedInstant(nextDate(d), 0, tz),
  }));
  const weeks: (typeof spans)[] = [];
  for (let i = 0; i < spans.length; i += 7) weeks.push(spans.slice(i, i + 7));

  return (
    <div className="bg-border grid gap-px overflow-hidden rounded-lg border" data-testid="change-calendar">
      <div className="grid grid-cols-7 gap-px">
        {spans.slice(0, 7).map((d) => (
          <div key={d.date} className="bg-muted/60 text-muted-foreground px-2 py-1 text-xs font-medium">
            {weekday.format(new Date(`${d.date}T00:00:00Z`))}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        <div key={week[0]!.date} className="grid grid-cols-7 gap-px">
          {week.map((day) => {
            const seasons = cal.seasons.filter((s) => inDay(s, day));
            const blackouts = cal.blackouts.filter((b) => inDay(b, day));
            const changes = cal.changes.filter((c) => inDay(c, day));
            const outside = month && !day.date.startsWith(month);
            return (
              <div
                key={day.date}
                className={cn(
                  "bg-background grid content-start gap-1 p-1.5",
                  view === "month" ? "min-h-28" : "min-h-64",
                  outside && "bg-muted/30 text-muted-foreground",
                  blackouts.some((b) => b.blocking) && "bg-danger-muted/20",
                )}
                data-testid="calendar-day"
                data-date={day.date}
              >
                <span
                  className={cn(
                    "text-xs",
                    day.date === today && "bg-primary text-primary-foreground w-fit rounded-full px-1.5 font-semibold",
                  )}
                >
                  {Number(day.date.slice(8))}
                </span>
                {seasons.map((s) => (
                  <span key={s.id} className="text-info flex items-center gap-1 truncate text-[11px]" title={s.name}>
                    <Sprout className="size-3 shrink-0" aria-hidden /> {s.name}
                  </span>
                ))}
                {blackouts.map((b) => (
                  <span
                    key={b.id}
                    className={cn(
                      "flex items-center gap-1 truncate rounded px-1 text-[11px]",
                      b.blocking ? "bg-danger-muted text-danger" : "bg-warning-muted text-warning",
                    )}
                    title={`${b.name}: ${b.blocking ? "no Normal or Standard changes" : "changes should wait"}${
                      b.services.length ? ` (${b.services.join(", ")})` : ""
                    }`}
                    data-testid="calendar-blackout"
                  >
                    {b.blocking ? (
                      <Ban className="size-3 shrink-0" aria-hidden />
                    ) : (
                      <TriangleAlert className="size-3 shrink-0" aria-hidden />
                    )}
                    {b.name}
                  </span>
                ))}
                {changes.map((c) => {
                  const starts = new Date(c.start) >= day.start;
                  const body = (
                    <>
                      <span className="font-mono">{c.key}</span>
                      {starts && <span className="text-muted-foreground"> {time.format(new Date(c.start))}</span>}
                      <span className="block truncate">{c.title}</span>
                    </>
                  );
                  const cls = cn("block rounded border px-1 py-0.5 text-[11px] leading-tight", STATUS_TONE[c.status]);
                  const title = `${c.key} ${c.title} · ${STATUS_LABELS[c.status]} · ${CHANGE_TYPE_LABELS[c.changeType]}${
                    c.riskLevel ? `, ${RISK_LABELS[c.riskLevel]} risk` : ""
                  }`;
                  return cal.canOpen ? (
                    <Link
                      key={c.id}
                      href={`/tickets/${c.key}`}
                      className={cn(cls, "hover:underline")}
                      title={title}
                      data-testid="calendar-change"
                    >
                      {body}
                    </Link>
                  ) : (
                    <span key={c.id} className={cls} title={title} data-testid="calendar-change">
                      {body}
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The same range as a list: every change with its window, for reading and for screen readers. */
export function ChangeList({ cal, tz }: { cal: ChangeCalendar; tz: string }) {
  const when = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: tz });
  if (!cal.changes.length)
    return <p className="text-muted-foreground text-sm">No changes with a window in these dates.</p>;
  return (
    <ul className="grid gap-2" data-testid="calendar-list">
      {cal.changes.map((c) => (
        <li key={c.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md border p-2 text-sm">
          <CalendarClock className="text-muted-foreground size-4 self-center" aria-hidden />
          {cal.canOpen ? (
            <Link href={`/tickets/${c.key}`} className="font-mono text-xs underline">
              {c.key}
            </Link>
          ) : (
            <span className="font-mono text-xs">{c.key}</span>
          )}
          <span className="font-medium">{c.title}</span>
          <span className="text-muted-foreground text-xs">
            {when.format(new Date(c.start))} – {when.format(new Date(c.end))}
          </span>
          <span className="text-xs">{STATUS_LABELS[c.status]}</span>
          <span className="text-muted-foreground text-xs">
            {CHANGE_TYPE_LABELS[c.changeType]}
            {c.riskLevel && <> · {RISK_LABELS[c.riskLevel]} risk</>}
            {c.implementer && <> · {c.implementer}</>}
            {c.services.length > 0 && <> · {c.services.join(", ")}</>}
            {c.sites.length > 0 && <> · {c.sites.join(", ")}</>}
          </span>
        </li>
      ))}
    </ul>
  );
}
