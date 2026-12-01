import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CalendarsEditor, SeasonsEditor } from "@/features/tickets/components/admin/calendars-editor";
import { HolidayRule } from "@/features/tickets/schemas";
import { listCalendars, listSeasonalPeriods } from "@/features/tickets/service/config";
import { listDivisions } from "@/features/admin/sites";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Calendars" };

const day = (d: Date) => d.toISOString().slice(0, 10);

export default async function CalendarsPage() {
  const actor = await requireActor();
  if (!can(actor, "servicedesk.configure")) notFound();
  const [calendars, seasons, divisions] = await Promise.all([listCalendars(), listSeasonalPeriods(), listDivisions()]);
  return (
    <div className="grid gap-10">
      <div>
        <h1 className="text-xl font-semibold">Calendars, holidays and seasons</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          When the SLA clocks run: working hours, the days off, and busy seasons such as harvest.
        </p>
      </div>
      <CalendarsEditor
        calendars={calendars.map((c) => ({
          id: c.id,
          name: c.name,
          description: c.description,
          timezone: c.timezone,
          is24x7: c.is24x7,
          hours: c.hours.map(({ weekday, startMinute, endMinute }) => ({ weekday, startMinute, endMinute })),
          holidays: c.holidays.map((h) => {
            const rule = HolidayRule.safeParse(h.rule);
            return { name: h.name, date: day(h.date), rule: rule.success ? rule.data : null };
          }),
          uses: c._count.slaPolicies + c._count.sites + c._count.seasonalPeriods,
        }))}
      />
      <SeasonsEditor
        calendars={calendars.map((c) => ({ id: c.id, name: c.name }))}
        divisions={divisions.map((d) => ({ id: d.id, name: d.name }))}
        seasons={seasons.map((s) => ({
          id: s.id,
          name: s.name,
          startsOn: day(s.startsOn),
          endsOn: day(s.endsOn),
          repeatsYearly: s.repeatsYearly,
          overrideCalendar: s.overrideCalendar,
          raiseImpactTo: s.raiseImpactTo,
          divisions: s.divisions.map((d) => ({ id: d.division.id, name: d.division.name })),
        }))}
      />
    </div>
  );
}
