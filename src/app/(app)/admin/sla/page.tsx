import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SlaEditor } from "@/features/tickets/components/admin/sla-editor";
import { listCalendars, listSlaPolicies } from "@/features/tickets/service/config";
import { calendarDayMinutes } from "@/features/tickets/sla/calendar-day";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "SLA policies" };

export default async function SlaPage() {
  const actor = await requireActor();
  if (!can(actor, "servicedesk.configure")) notFound();
  const [policies, calendars] = await Promise.all([listSlaPolicies(), listCalendars()]);
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">SLA policies</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          How fast tickets are answered and resolved, by priority. Clocks pause while a ticket is Pending or awaiting
          approval; agents are warned when most of the time is used, and the team lead hears about breaches.
        </p>
      </div>
      <SlaEditor
        calendars={calendars.map((c) => ({
          id: c.id,
          name: c.name,
          is24x7: c.is24x7,
          dayMinutes: calendarDayMinutes(c),
        }))}
        policies={policies.map((p) => ({
          id: p.id,
          name: p.name,
          priority: p.priority,
          ticketTypes: p.ticketTypes.filter((t) => t === "INCIDENT" || t === "SERVICE_REQUEST"),
          responseMinutes: p.responseMinutes,
          resolutionMinutes: p.resolutionMinutes,
          warnAtPercent: p.warnAtPercent,
          isActive: p.isActive,
          calendar: p.calendar,
        }))}
      />
    </section>
  );
}
