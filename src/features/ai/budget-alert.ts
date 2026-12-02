import "server-only";
import { notify } from "@/features/tickets/service/notify";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { rolesWith } from "@/server/authz";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import { budgetStatus } from "./budget";
import type { AiSettings } from "./settings";

/**
 * Budget alerts (PLAN.md §12.1 I): Admins hear once a month when spend reaches 80% of the cap,
 * and once when it reaches the cap and Claude calls stop. Called by the provider only when a call
 * may have crossed a line, so it costs nothing most of the time.
 */

const STATE_KEY = "ai.budgetAlert";
export const ALERT_AT = 0.8;

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Sends the alert for the level reached, unless it was already sent this month. */
export async function maybeAlertBudget(s: Pick<AiSettings, "budgetUsd">, now = new Date()): Promise<80 | 100 | null> {
  const b = await budgetStatus(s, now);
  const level = b.blocked ? 100 : b.ratio >= ALERT_AT ? 80 : 0;
  if (!level) return null;
  const month = b.since.toISOString();
  // Claimed atomically: concurrent calls can't send the same alert twice.
  const claimed = await db.$queryRaw<Array<{ key: string }>>`
    INSERT INTO system_state (key, value, created_at, updated_at)
    VALUES (${STATE_KEY}, ${JSON.stringify({ month, level })}::jsonb, now(), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    WHERE system_state.value->>'month' IS DISTINCT FROM ${month}
       OR COALESCE((system_state.value->>'level')::int, 0) < ${level}
    RETURNING key`;
  if (!claimed.length) return null;

  const admins = await db.user.findMany({
    where: { isActive: true, roles: { hasSome: rolesWith("ai.configure") } },
    select: { id: true },
  });
  const spent = `${usd(b.spentUsd)} of the ${usd(b.capUsd)} monthly AI budget`;
  const title =
    level === 100 ? "AI budget reached: Claude features are paused" : "AI spend has reached 80% of this month's budget";
  const body =
    level === 100
      ? `${spent} is spent. Ask the docs, triage, drafts and summaries are paused until the 1st, or until the budget is raised in Admin → AI. Search, related pages and duplicate checks keep working.`
      : `${spent} is spent. At 100%, Claude features pause until the 1st, or until the budget is raised in Admin → AI.`;
  await mutate(systemActor(), async (tx) => {
    const r = await notify(tx, {
      userIds: admins.map((a) => a.id),
      event: "ai.budget",
      title,
      body,
      link: "/admin/ai/usage",
    });
    await audit(tx, {
      action: "ai.budget_alert",
      entityType: "system",
      summary: title,
      after: { level, spentUsd: b.spentUsd, capUsd: b.capUsd, recipients: r.userIds.length + r.emails.length },
    });
  });
  return level;
}
