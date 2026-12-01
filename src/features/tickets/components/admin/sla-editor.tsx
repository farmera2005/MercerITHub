"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { saveSlaPolicyAction, setActiveAction } from "../../config-actions";
import {
  Check,
  Field,
  formatMinutes,
  FormError,
  Select,
  splitMinutes,
  toMinutes,
  useAction,
  type DurationUnit,
} from "./ui";

type Priority = "P1" | "P2" | "P3" | "P4" | "P5";
type TicketType = "INCIDENT" | "SERVICE_REQUEST";

export interface CalendarOption {
  id: string;
  name: string;
  is24x7: boolean;
  /** Its longest working day, in minutes: what "1 business day" means on it. */
  dayMinutes: number;
}

export interface SlaPolicyRow {
  id: string;
  name: string;
  priority: Priority;
  ticketTypes: TicketType[];
  responseMinutes: number;
  resolutionMinutes: number | null;
  warnAtPercent: number;
  isActive: boolean;
  calendar: { id: string; name: string };
}

interface Duration {
  value: string;
  unit: DurationUnit;
}

function DurationInput({ id, value, onChange }: { id: string; value: Duration; onChange: (d: Duration) => void }) {
  return (
    <div className="flex gap-2">
      <Input
        id={id}
        type="number"
        min={1}
        step="any"
        className="w-24"
        value={value.value}
        onChange={(e) => onChange({ ...value, value: e.target.value })}
        required
      />
      <Select
        aria-label="Unit"
        className="w-40"
        value={value.unit}
        onChange={(e) => onChange({ ...value, unit: e.target.value as DurationUnit })}
      >
        <option value="minutes">minutes</option>
        <option value="hours">hours</option>
        <option value="days">days</option>
      </Select>
    </div>
  );
}

export function SlaEditor({ policies, calendars }: { policies: SlaPolicyRow[]; calendars: CalendarOption[] }) {
  const cal = (id: string) => calendars.find((c) => c.id === id);
  const empty = {
    name: "",
    priority: "P3" as Priority,
    ticketTypes: ["INCIDENT", "SERVICE_REQUEST"] as TicketType[],
    response: { value: "4", unit: "hours" as DurationUnit },
    resolution: { value: "3", unit: "days" as DurationUnit },
    bestEffort: false,
    calendarId: calendars.find((c) => !c.is24x7)?.id ?? calendars[0]?.id ?? "",
    warnAtPercent: "75",
  };
  const [draft, setDraft] = useState<typeof empty & { id?: string }>(empty);
  const { run, pending, error, setError } = useAction();
  const dayMinutes = cal(draft.calendarId)?.dayMinutes ?? 1440;

  function edit(p: SlaPolicyRow) {
    setError(undefined);
    const dm = cal(p.calendar.id)?.dayMinutes ?? 1440;
    const r = splitMinutes(p.responseMinutes, dm);
    const s = p.resolutionMinutes ? splitMinutes(p.resolutionMinutes, dm) : { value: 1, unit: "days" as DurationUnit };
    setDraft({
      id: p.id,
      name: p.name,
      priority: p.priority,
      ticketTypes: p.ticketTypes,
      response: { value: String(r.value), unit: r.unit },
      resolution: { value: String(s.value), unit: s.unit },
      bestEffort: p.resolutionMinutes === null,
      calendarId: p.calendar.id,
      warnAtPercent: String(p.warnAtPercent),
    });
  }

  const toggleType = (t: TicketType) =>
    setDraft({
      ...draft,
      ticketTypes: draft.ticketTypes.includes(t) ? draft.ticketTypes.filter((x) => x !== t) : [...draft.ticketTypes, t],
    });

  return (
    <div className="grid gap-6">
      <Table data-testid="sla-policies">
        <TableHeader>
          <TableRow>
            <TableHead>Policy</TableHead>
            <TableHead>Respond within</TableHead>
            <TableHead>Resolve within</TableHead>
            <TableHead>Calendar</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {policies.map((p) => {
            const c = cal(p.calendar.id);
            const business = !c?.is24x7;
            return (
              <TableRow key={p.id} className={p.isActive ? undefined : "opacity-60"}>
                <TableCell>
                  <Badge variant="outline" className="mr-2">
                    {p.priority}
                  </Badge>
                  <span className="font-medium">{p.name}</span>
                  {p.ticketTypes.length === 1 && (
                    <span className="text-muted-foreground ml-1 text-xs">
                      ({p.ticketTypes[0] === "INCIDENT" ? "incidents" : "requests"} only)
                    </span>
                  )}
                  {!p.isActive && (
                    <Badge variant="outline" className="ml-2">
                      off
                    </Badge>
                  )}
                </TableCell>
                <TableCell>{formatMinutes(p.responseMinutes, c?.dayMinutes ?? 1440, business)}</TableCell>
                <TableCell>{formatMinutes(p.resolutionMinutes, c?.dayMinutes ?? 1440, business)}</TableCell>
                <TableCell>{p.calendar.name}</TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  <Button type="button" variant="ghost" size="sm" onClick={() => edit(p)}>
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => run(setActiveAction, { kind: "slaPolicy", id: p.id, isActive: !p.isActive })}
                  >
                    {p.isActive ? "Turn off" : "Turn on"}
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <form
        method="post"
        className="grid max-w-xl gap-3 rounded-lg border p-4"
        aria-label="SLA policy"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            saveSlaPolicyAction,
            {
              id: draft.id,
              name: draft.name,
              priority: draft.priority,
              ticketTypes: draft.ticketTypes,
              calendarId: draft.calendarId,
              warnAtPercent: Number(draft.warnAtPercent),
              responseMinutes: toMinutes(Number(draft.response.value), draft.response.unit, dayMinutes),
              resolutionMinutes: draft.bestEffort
                ? null
                : toMinutes(Number(draft.resolution.value), draft.resolution.unit, dayMinutes),
            },
            () => setDraft(empty),
          );
        }}
      >
        <h3 className="text-sm font-medium">{draft.id ? `Edit ${draft.name}` : "Add a policy"}</h3>
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <Field id="sla-name" label="Name">
            <Input
              id="sla-name"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              required
            />
          </Field>
          <Field id="sla-priority" label="Priority">
            <Select
              id="sla-priority"
              value={draft.priority}
              onChange={(e) => setDraft({ ...draft, priority: e.target.value as Priority })}
            >
              {(["P1", "P2", "P3", "P4", "P5"] as const).map((p) => (
                <option key={p}>{p}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field
          id="sla-calendar"
          label="Calendar"
          hint="The clock only runs in this calendar's hours. Days mean its working days."
        >
          <Select
            id="sla-calendar"
            value={draft.calendarId}
            onChange={(e) => setDraft({ ...draft, calendarId: e.target.value })}
          >
            {calendars.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="sla-response" label="Respond within">
          <DurationInput
            id="sla-response"
            value={draft.response}
            onChange={(response) => setDraft({ ...draft, response })}
          />
        </Field>
        <Field id="sla-resolution" label="Resolve within">
          {!draft.bestEffort && (
            <DurationInput
              id="sla-resolution"
              value={draft.resolution}
              onChange={(resolution) => setDraft({ ...draft, resolution })}
            />
          )}
          <Check
            id="sla-best-effort"
            label="Best effort (no resolution target)"
            checked={draft.bestEffort}
            onChange={(bestEffort) => setDraft({ ...draft, bestEffort })}
          />
        </Field>
        <Field id="sla-warn" label="Warn at (% of the time used)">
          <Input
            id="sla-warn"
            type="number"
            min={1}
            max={99}
            className="w-24"
            value={draft.warnAtPercent}
            onChange={(e) => setDraft({ ...draft, warnAtPercent: e.target.value })}
          />
        </Field>
        <div className="flex gap-4">
          <Check
            id="sla-inc"
            label="Incidents"
            checked={draft.ticketTypes.includes("INCIDENT")}
            onChange={() => toggleType("INCIDENT")}
          />
          <Check
            id="sla-req"
            label="Requests"
            checked={draft.ticketTypes.includes("SERVICE_REQUEST")}
            onChange={() => toggleType("SERVICE_REQUEST")}
          />
        </div>
        <FormError error={error} />
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {draft.id ? "Save policy" : "Add policy"}
          </Button>
          {draft.id && (
            <Button type="button" variant="ghost" onClick={() => setDraft(empty)}>
              Cancel
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
