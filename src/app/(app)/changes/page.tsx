import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChangeCalendarView, ChangeList } from "@/features/tickets/components/change-calendar";
import { changeCalendar, mayViewCalendar } from "@/features/tickets/service/change-config";
import { localParts, nextDate, weekdayOf, zonedInstant } from "@/features/tickets/sla/business-time";
import { BUSINESS_TZ } from "@/lib/format";
import { cn } from "@/lib/utils";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Changes" };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const addMonths = (month: string, n: number) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};

/** Changes → Calendar (PLAN.md §13.1 I): agents and the change approval group. */
export default async function ChangesPage({ searchParams }: PageProps<"/changes">) {
  const actor = await requireActor();
  if (!(await mayViewCalendar(actor))) notFound();
  const sp = await searchParams;
  const view = sp.view === "week" ? "week" : "month";
  const today = localParts(new Date(), BUSINESS_TZ).date;
  const anchor = typeof sp.date === "string" && DAY.test(sp.date) ? sp.date : today;

  let days: string[] = [];
  let month: string | undefined;
  let prev: string;
  let next: string;
  let heading: string;
  if (view === "month") {
    month = anchor.slice(0, 7);
    const first = `${month}-01`;
    let d = addDays(first, -weekdayOf(first));
    const last = addDays(`${addMonths(month, 1)}-01`, -1);
    while (d <= last || days.length % 7) {
      days.push(d);
      d = nextDate(d);
    }
    prev = `${addMonths(month, -1)}-01`;
    next = `${addMonths(month, 1)}-01`;
    heading = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(
      new Date(`${first}T00:00:00Z`),
    );
  } else {
    const start = addDays(anchor, -weekdayOf(anchor));
    days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    prev = addDays(start, -7);
    next = addDays(start, 7);
    const f = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
    heading = `${f.format(new Date(`${days[0]}T00:00:00Z`))} – ${f.format(new Date(`${days[6]}T00:00:00Z`))}`;
  }
  const range = {
    start: zonedInstant(days[0]!, 0, BUSINESS_TZ),
    end: zonedInstant(nextDate(days.at(-1)!), 0, BUSINESS_TZ),
  };
  const cal = await changeCalendar(actor, range);
  const href = (q: { view?: string; date?: string }) =>
    `/changes?${new URLSearchParams({ view: q.view ?? view, date: q.date ?? anchor })}`;

  return (
    <main className="mx-auto grid max-w-screen-2xl gap-4 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Changes</h1>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {can(actor, "tickets.work") && (
            <>
              <Button asChild size="sm" variant="outline">
                <Link href="/tickets?queue=all&type=CHANGE&status=open">All open changes</Link>
              </Button>
              <Button asChild size="sm">
                <Link href="/changes/new">
                  <Plus className="size-4" aria-hidden /> New change
                </Link>
              </Button>
            </>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild size="icon" variant="outline" aria-label="Earlier">
          <Link href={href({ date: prev })}>
            <ChevronLeft className="size-4" />
          </Link>
        </Button>
        <Button asChild size="sm" variant="outline">
          <Link href={href({ date: today })}>Today</Link>
        </Button>
        <Button asChild size="icon" variant="outline" aria-label="Later">
          <Link href={href({ date: next })}>
            <ChevronRight className="size-4" />
          </Link>
        </Button>
        <h2 className="font-medium" data-testid="calendar-heading">
          {heading}
        </h2>
        <nav className="ml-auto flex rounded-md border text-sm" aria-label="View">
          {(["month", "week"] as const).map((v) => (
            <Link
              key={v}
              href={href({ view: v })}
              aria-current={view === v ? "page" : undefined}
              className={cn("px-3 py-1 capitalize", view === v ? "bg-accent font-medium" : "hover:bg-accent/60")}
            >
              {v}
            </Link>
          ))}
        </nav>
      </div>
      <ChangeCalendarView cal={cal} days={days} month={month} view={view} today={today} tz={BUSINESS_TZ} />
      <p className="text-muted-foreground text-xs">
        Dashed: not approved yet. Red: a blocking blackout window (no Normal or Standard changes); amber: changes should
        wait. Times are {BUSINESS_TZ.replace(/_/g, " ")} time.
      </p>
      <section className="grid gap-2">
        <h2 className="font-medium">In these dates</h2>
        <ChangeList cal={cal} tz={BUSINESS_TZ} />
      </section>
    </main>
  );
}
