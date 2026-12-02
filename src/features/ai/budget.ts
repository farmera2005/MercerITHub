import "server-only";
import { localParts, zonedInstant } from "@/features/tickets/sla/business-time";
import { TIME_ZONE } from "@/features/tickets/defaults";
import { db } from "@/server/db";
import type { AiSettings } from "./settings";

/** The business time zone (decision 30): months start at midnight on the 1st there. */
const TZ = process.env.NEXT_PUBLIC_BUSINESS_TIMEZONE ?? TIME_ZONE;

export const businessTimeZone = () => TZ;

/** Midnight on the 1st of `now`'s month, in the business time zone. */
export function monthStart(now: Date, tz = TZ): Date {
  const { date } = localParts(now, tz);
  return zonedInstant(`${date.slice(0, 8)}01`, 0, tz);
}

export interface BudgetStatus {
  spentUsd: number;
  capUsd: number;
  /** spent / cap */
  ratio: number;
  /** At or over the cap: Claude calls stop (decision 38); embeddings continue. */
  blocked: boolean;
  since: Date;
}

/** Month-to-date spend from the call log, against the cap. */
export async function budgetStatus(s: Pick<AiSettings, "budgetUsd">, now = new Date()): Promise<BudgetStatus> {
  const since = monthStart(now);
  const agg = await db.aiCallLog.aggregate({ where: { createdAt: { gte: since } }, _sum: { costUsd: true } });
  const spentUsd = Number(agg._sum.costUsd ?? 0);
  return { spentUsd, capUsd: s.budgetUsd, ratio: spentUsd / s.budgetUsd, blocked: spentUsd >= s.budgetUsd, since };
}
