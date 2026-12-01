"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  addHolidayAction,
  deleteCalendarAction,
  deleteSeasonalPeriodAction,
  removeHolidayAction,
  saveCalendarAction,
  saveSeasonalPeriodAction,
} from "../../config-actions";
import type { HolidayRule } from "../../schemas";
import { describeRule, MONTHS, WEEKDAYS } from "../../sla/holidays";
import { Check, Field, FormError, SectionHeading, Select, fromTime, toTime, useAction } from "./ui";

export interface CalendarRow {
  id: string;
  name: string;
  description: string | null;
  timezone: string;
  is24x7: boolean;
  hours: Array<{ weekday: number; startMinute: number; endMinute: number }>;
  holidays: Array<{ name: string; date: string; rule: HolidayRule | null }>;
  uses: number;
}

export interface SeasonRow {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
  repeatsYearly: boolean;
  overrideCalendar: { id: string; name: string } | null;
  raiseImpactTo: "HIGH" | "MEDIUM" | "LOW" | null;
  divisions: Array<{ id: string; name: string }>;
}

const ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "UTC"];
const DAYS = [1, 2, 3, 4, 5, 6, 0]; // Monday first

type Week = Record<number, { on: boolean; start: string; end: string }>;

function weekFrom(hours: CalendarRow["hours"]): Week {
  const w: Week = {};
  for (const d of DAYS) {
    const h = hours.find((x) => x.weekday === d);
    w[d] = h
      ? { on: true, start: toTime(h.startMinute), end: toTime(h.endMinute) }
      : { on: false, start: "08:00", end: "17:00" };
  }
  return w;
}

function hoursSummary(c: CalendarRow): string {
  if (c.is24x7) return "Every hour of every day";
  const byTime = new Map<string, number[]>();
  for (const h of c.hours) {
    const k = `${toTime(h.startMinute)}–${toTime(h.endMinute)}`;
    byTime.set(k, [...(byTime.get(k) ?? []), h.weekday]);
  }
  return [...byTime.entries()]
    .map(([t, days]) => `${days.map((d) => WEEKDAYS[d]!.slice(0, 3)).join(", ")} ${t}`)
    .join("; ");
}

export function CalendarsEditor({ calendars }: { calendars: CalendarRow[] }) {
  // Open on a working-hours calendar: 24x7 has nothing to set up.
  const [selectedId, setSelectedId] = useState<string | undefined>(
    (calendars.find((c) => !c.is24x7) ?? calendars[0])?.id,
  );
  const selected = calendars.find((c) => c.id === selectedId);
  return (
    <div className="grid gap-8">
      <section className="grid gap-3">
        <SectionHeading title="Calendars">
          When SLA clocks run. Each SLA policy uses one; a site can use its own for business hours.
        </SectionHeading>
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Calendars">
          {calendars.map((c) => (
            <Button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={c.id === selectedId}
              variant={c.id === selectedId ? "default" : "outline"}
              size="sm"
              onClick={() => setSelectedId(c.id)}
            >
              {c.name}
            </Button>
          ))}
          <Button
            type="button"
            role="tab"
            aria-selected={selectedId === undefined}
            variant={selectedId === undefined ? "default" : "outline"}
            size="sm"
            onClick={() => setSelectedId(undefined)}
          >
            + New calendar
          </Button>
        </div>
        <CalendarForm key={selected?.id ?? "new"} calendar={selected} onCreated={setSelectedId} />
      </section>
      {selected && !selected.is24x7 && <HolidaysEditor key={`h-${selected.id}`} calendar={selected} />}
    </div>
  );
}

function CalendarForm({ calendar, onCreated }: { calendar?: CalendarRow; onCreated: (id: string) => void }) {
  const [name, setName] = useState(calendar?.name ?? "");
  const [description, setDescription] = useState(calendar?.description ?? "");
  const [timezone, setTimezone] = useState(calendar?.timezone ?? "America/New_York");
  const [is24x7, set24x7] = useState(calendar?.is24x7 ?? false);
  const [week, setWeek] = useState<Week>(weekFrom(calendar?.hours ?? []));
  const { run, pending, error } = useAction();
  const setDay = (d: number, patch: Partial<Week[number]>) => setWeek({ ...week, [d]: { ...week[d]!, ...patch } });

  return (
    <form
      method="post"
      className="grid max-w-2xl gap-3 rounded-lg border p-4"
      aria-label="Calendar"
      onSubmit={(e) => {
        e.preventDefault();
        void run(
          saveCalendarAction,
          {
            id: calendar?.id,
            name,
            description,
            timezone,
            is24x7,
            hours: is24x7
              ? []
              : DAYS.filter((d) => week[d]!.on).map((d) => ({
                  weekday: d,
                  startMinute: fromTime(week[d]!.start),
                  endMinute: fromTime(week[d]!.end),
                })),
          },
          (r) => !calendar && onCreated(r.id),
        );
      }}
    >
      {calendar && <p className="text-muted-foreground text-xs">{hoursSummary(calendar)}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="cal-name" label="Name">
          <Input id="cal-name" value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field id="cal-tz" label="Time zone">
          <Input id="cal-tz" list="cal-zones" value={timezone} onChange={(e) => setTimezone(e.target.value)} required />
          <datalist id="cal-zones">
            {ZONES.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </Field>
      </div>
      <Field id="cal-desc" label="Description (optional)">
        <Input id="cal-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Check id="cal-247" label="24x7: every hour of every day" checked={is24x7} onChange={set24x7} />
      {!is24x7 && (
        <table className="text-sm" aria-label="Working hours">
          <tbody>
            {DAYS.map((d) => (
              <tr key={d}>
                <td className="py-1 pr-3">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="accent-primary size-4"
                      checked={week[d]!.on}
                      onChange={(e) => setDay(d, { on: e.target.checked })}
                    />
                    {WEEKDAYS[d]}
                  </label>
                </td>
                <td className="py-1 pr-2">
                  <Input
                    type="time"
                    aria-label={`${WEEKDAYS[d]} start`}
                    className="w-32"
                    disabled={!week[d]!.on}
                    value={week[d]!.start}
                    onChange={(e) => setDay(d, { start: e.target.value })}
                  />
                </td>
                <td className="text-muted-foreground py-1 pr-2">to</td>
                <td className="py-1">
                  <Input
                    type="time"
                    aria-label={`${WEEKDAYS[d]} end`}
                    className="w-32"
                    disabled={!week[d]!.on}
                    value={week[d]!.end}
                    onChange={(e) => setDay(d, { end: e.target.value })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <FormError error={error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {calendar ? "Save calendar" : "Add calendar"}
        </Button>
        {calendar && calendar.uses === 0 && (
          <Button type="button" variant="ghost" onClick={() => run(deleteCalendarAction, { id: calendar.id })}>
            Delete
          </Button>
        )}
      </div>
    </form>
  );
}

type RuleKind = "once" | "fixed" | "nth";

function HolidaysEditor({ calendar }: { calendar: CalendarRow }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<RuleKind>("fixed");
  const [date, setDate] = useState("");
  const [month, setMonth] = useState(1);
  const [day, setDay] = useState(1);
  const [observed, setObserved] = useState(true);
  const [weekday, setWeekday] = useState(1);
  const [nth, setNth] = useState<1 | 2 | 3 | 4 | -1>(1);
  const [offsetDays, setOffsetDays] = useState(0);
  const { run, pending, error } = useAction();

  // One row per repeating holiday (its next date), and each one-off date.
  const today = new Date().toISOString().slice(0, 10);
  const rows = new Map<string, { name: string; rule: HolidayRule | null; dates: string[] }>();
  for (const h of calendar.holidays) {
    const key = h.rule ? `rule:${h.name}` : `once:${h.date}`;
    const row = rows.get(key) ?? { name: h.name, rule: h.rule, dates: [] };
    row.dates.push(h.date);
    rows.set(key, row);
  }

  return (
    <section className="grid gap-3">
      <SectionHeading title={`Holidays on ${calendar.name}`}>
        Business-hours clocks don&apos;t run on these days. Repeating holidays fill in each year by themselves.
      </SectionHeading>
      {rows.size === 0 ? (
        <p className="text-muted-foreground text-sm">No holidays yet.</p>
      ) : (
        <ul className="grid max-w-2xl gap-1 text-sm" data-testid="holidays">
          {[...rows.values()].map((r) => {
            const next = r.dates.filter((d) => d >= today).sort()[0];
            return (
              <li
                key={r.name + r.dates[0]}
                className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5"
              >
                <span>
                  <span className="font-medium">{r.name}</span>{" "}
                  <span className="text-muted-foreground">
                    {r.rule ? `${describeRule(r.rule)}${next ? `; next ${next}` : ""}` : r.dates[0]}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    run(removeHolidayAction, {
                      calendarId: calendar.id,
                      name: r.name,
                      date: r.rule ? undefined : r.dates[0],
                    })
                  }
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <form
        method="post"
        className="grid max-w-2xl gap-3 rounded-lg border p-4"
        aria-label="Holiday"
        onSubmit={(e) => {
          e.preventDefault();
          const rule: HolidayRule | null =
            kind === "fixed" ? { month, day, observed } : kind === "nth" ? { month, weekday, nth, offsetDays } : null;
          void run(addHolidayAction, { calendarId: calendar.id, name, date: kind === "once" ? date : null, rule }, () =>
            setName(""),
          );
        }}
      >
        <h3 className="text-sm font-medium">Add a holiday</h3>
        <Field id="hol-name" label="Name">
          <Input
            id="hol-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Thanksgiving"
            required
          />
        </Field>
        <fieldset className="flex flex-wrap gap-4 text-sm">
          <legend className="sr-only">Repeats</legend>
          {(
            [
              ["fixed", "Same date every year"],
              ["nth", "A weekday every year (e.g. 4th Thursday)"],
              ["once", "One date only"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="flex items-center gap-2">
              <input type="radio" name="hol-kind" checked={kind === k} onChange={() => setKind(k)} />
              {label}
            </label>
          ))}
        </fieldset>
        {kind === "once" && (
          <Field id="hol-date" label="Date">
            <Input
              id="hol-date"
              type="date"
              className="w-44"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              required
            />
          </Field>
        )}
        {kind !== "once" && (
          <div className="flex flex-wrap items-end gap-3">
            {kind === "nth" && (
              <>
                <Field id="hol-nth" label="Which">
                  <Select
                    id="hol-nth"
                    className="w-28"
                    value={nth}
                    onChange={(e) => setNth(Number(e.target.value) as typeof nth)}
                  >
                    <option value={1}>First</option>
                    <option value={2}>Second</option>
                    <option value={3}>Third</option>
                    <option value={4}>Fourth</option>
                    <option value={-1}>Last</option>
                  </Select>
                </Field>
                <Field id="hol-weekday" label="Weekday">
                  <Select
                    id="hol-weekday"
                    className="w-36"
                    value={weekday}
                    onChange={(e) => setWeekday(Number(e.target.value))}
                  >
                    {WEEKDAYS.map((w, i) => (
                      <option key={w} value={i}>
                        {w}
                      </option>
                    ))}
                  </Select>
                </Field>
              </>
            )}
            <Field id="hol-month" label={kind === "nth" ? "of" : "Month"}>
              <Select id="hol-month" className="w-36" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </Select>
            </Field>
            {kind === "fixed" && (
              <Field id="hol-day" label="Day">
                <Input
                  id="hol-day"
                  type="number"
                  min={1}
                  max={31}
                  className="w-20"
                  value={day}
                  onChange={(e) => setDay(Number(e.target.value))}
                />
              </Field>
            )}
            {kind === "nth" && (
              <Field id="hol-offset" label="Plus days">
                <Input
                  id="hol-offset"
                  type="number"
                  min={0}
                  max={6}
                  className="w-20"
                  value={offsetDays}
                  onChange={(e) => setOffsetDays(Number(e.target.value))}
                />
              </Field>
            )}
          </div>
        )}
        {kind === "fixed" && (
          <Check
            id="hol-observed"
            label="On a weekend, take the Friday before or the Monday after"
            checked={observed}
            onChange={setObserved}
          />
        )}
        <FormError error={error} />
        <div>
          <Button type="submit" disabled={pending}>
            Add holiday
          </Button>
        </div>
      </form>
    </section>
  );
}

export function SeasonsEditor({
  seasons,
  calendars,
  divisions,
}: {
  seasons: SeasonRow[];
  calendars: Array<{ id: string; name: string }>;
  divisions: Array<{ id: string; name: string }>;
}) {
  const empty = {
    name: "",
    startsOn: "",
    endsOn: "",
    repeatsYearly: true,
    overrideCalendarId: "",
    raiseImpactTo: "" as "" | "HIGH" | "MEDIUM",
    divisionIds: [] as string[],
  };
  const [draft, setDraft] = useState<typeof empty & { id?: string }>(empty);
  const { run, pending, error, setError } = useAction();
  const md = (iso: string, yearly: boolean) =>
    yearly ? `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}` : iso;

  return (
    <section className="grid gap-3">
      <SectionHeading title="Seasonal periods">
        For harvest and other busy times: the clocks follow another calendar (e.g. longer hours), and tickets about
        harvest-critical or site-system services at sites in the chosen divisions can get a higher impact.
      </SectionHeading>
      {seasons.length === 0 ? (
        <p className="text-muted-foreground text-sm">None yet.</p>
      ) : (
        <Table data-testid="seasons">
          <TableHeader>
            <TableRow>
              <TableHead>Period</TableHead>
              <TableHead>Dates</TableHead>
              <TableHead>Calendar</TableHead>
              <TableHead>Impact</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {seasons.map((s) => (
              <TableRow key={s.id}>
                <TableCell className="font-medium">{s.name}</TableCell>
                <TableCell>
                  {md(s.startsOn, s.repeatsYearly)} – {md(s.endsOn, s.repeatsYearly)}
                  {s.repeatsYearly && (
                    <Badge variant="outline" className="ml-2">
                      every year
                    </Badge>
                  )}
                </TableCell>
                <TableCell>{s.overrideCalendar?.name ?? "unchanged"}</TableCell>
                <TableCell>
                  {s.raiseImpactTo
                    ? `${s.raiseImpactTo.toLowerCase()} for ${s.divisions.map((d) => d.name).join(", ") || "all divisions"}`
                    : "unchanged"}
                </TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setError(undefined);
                      setDraft({
                        id: s.id,
                        name: s.name,
                        startsOn: s.startsOn,
                        endsOn: s.endsOn,
                        repeatsYearly: s.repeatsYearly,
                        overrideCalendarId: s.overrideCalendar?.id ?? "",
                        raiseImpactTo: (s.raiseImpactTo ?? "") as "" | "HIGH" | "MEDIUM",
                        divisionIds: s.divisions.map((d) => d.id),
                      });
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => run(deleteSeasonalPeriodAction, { id: s.id })}
                  >
                    Delete
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <form
        method="post"
        className="grid max-w-2xl gap-3 rounded-lg border p-4"
        aria-label="Seasonal period"
        onSubmit={(e) => {
          e.preventDefault();
          void run(saveSeasonalPeriodAction, { ...draft, raiseImpactTo: draft.raiseImpactTo || null }, () =>
            setDraft(empty),
          );
        }}
      >
        <h3 className="text-sm font-medium">{draft.id ? `Edit ${draft.name}` : "Add a period"}</h3>
        <Field id="sea-name" label="Name">
          <Input
            id="sea-name"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="Fall harvest"
            required
          />
        </Field>
        <div className="flex flex-wrap gap-3">
          <Field id="sea-start" label="From">
            <Input
              id="sea-start"
              type="date"
              className="w-44"
              value={draft.startsOn}
              onChange={(e) => setDraft({ ...draft, startsOn: e.target.value })}
              required
            />
          </Field>
          <Field id="sea-end" label="To">
            <Input
              id="sea-end"
              type="date"
              className="w-44"
              value={draft.endsOn}
              onChange={(e) => setDraft({ ...draft, endsOn: e.target.value })}
              required
            />
          </Field>
        </div>
        <Check
          id="sea-yearly"
          label="Every year (only the month and day count)"
          checked={draft.repeatsYearly}
          onChange={(repeatsYearly) => setDraft({ ...draft, repeatsYearly })}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="sea-cal" label="Clocks follow">
            <Select
              id="sea-cal"
              value={draft.overrideCalendarId}
              onChange={(e) => setDraft({ ...draft, overrideCalendarId: e.target.value })}
            >
              <option value="">The usual calendar</option>
              {calendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="sea-impact" label="Raise impact to">
            <Select
              id="sea-impact"
              value={draft.raiseImpactTo}
              onChange={(e) => setDraft({ ...draft, raiseImpactTo: e.target.value as "" | "HIGH" | "MEDIUM" })}
            >
              <option value="">Don&apos;t change it</option>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
            </Select>
          </Field>
        </div>
        {draft.raiseImpactTo && (
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-sm font-medium">For sites in</legend>
            <div className="flex flex-wrap gap-4">
              {divisions.map((d) => (
                <Check
                  key={d.id}
                  id={`sea-div-${d.id}`}
                  label={d.name}
                  checked={draft.divisionIds.includes(d.id)}
                  onChange={(on) =>
                    setDraft({
                      ...draft,
                      divisionIds: on ? [...draft.divisionIds, d.id] : draft.divisionIds.filter((x) => x !== d.id),
                    })
                  }
                />
              ))}
            </div>
          </fieldset>
        )}
        <FormError error={error} />
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {draft.id ? "Save period" : "Add period"}
          </Button>
          {draft.id && (
            <Button type="button" variant="ghost" onClick={() => setDraft(empty)}>
              Cancel
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}
