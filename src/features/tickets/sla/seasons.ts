import type { Level, Priority } from "@/generated/prisma/enums";

/**
 * Seasonal periods (decision 31; e.g. harvest) and the priority they lead to. Pure.
 * A yearly period compares month and day only, and may span New Year (Dec 15 – Jan 10).
 */
export interface SeasonData {
  startsOn: string; // YYYY-MM-DD
  endsOn: string;
  repeatsYearly: boolean;
  overrideCalendarId: string | null;
  raiseImpactTo: Level | null;
  /** Empty: every division. */
  divisionIds: string[];
}

export function seasonCovers(s: SeasonData, date: string): boolean {
  if (!s.repeatsYearly) return date >= s.startsOn && date <= s.endsOn;
  const md = date.slice(5);
  const from = s.startsOn.slice(5);
  const to = s.endsOn.slice(5);
  return from <= to ? md >= from && md <= to : md >= from || md <= to;
}

const appliesTo = (s: SeasonData, divisionId: string | null) =>
  s.divisionIds.length === 0 || (divisionId !== null && s.divisionIds.includes(divisionId));

/** The calendar a season swaps in on a date for a ticket's division, if any. */
export function seasonalCalendarId(seasons: SeasonData[], date: string, divisionId: string | null): string | null {
  return (
    seasons.find((s) => s.overrideCalendarId && seasonCovers(s, date) && appliesTo(s, divisionId))
      ?.overrideCalendarId ?? null
  );
}

const RANK: Record<Level, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };
export const higher = (a: Level, b: Level): Level => (RANK[a] >= RANK[b] ? a : b);

/**
 * The impact a ticket counts with today: raised by a season covering the date when the service is
 * harvest-critical or a site system and the ticket's site is in one of the season's divisions.
 */
export function effectiveImpact(
  impact: Level,
  ctx: {
    seasons: SeasonData[];
    date: string;
    divisionId: string | null;
    service: { isHarvestCritical: boolean; isSiteSystem: boolean } | null;
  },
): { impact: Level; boosted: boolean } {
  if (!ctx.service || !(ctx.service.isHarvestCritical || ctx.service.isSiteSystem)) return { impact, boosted: false };
  let result = impact;
  for (const s of ctx.seasons) {
    if (s.raiseImpactTo && seasonCovers(s, ctx.date) && appliesTo(s, ctx.divisionId)) {
      result = higher(result, s.raiseImpactTo);
    }
  }
  return { impact: result, boosted: result !== impact };
}

export type Matrix = Record<Level, Record<Level, Priority>>;

export function priorityFor(matrix: Matrix, impact: Level, urgency: Level): Priority {
  return matrix[impact]?.[urgency] ?? "P3";
}
