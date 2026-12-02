import "server-only";
import type { Actor } from "@/server/actor";
import { assertCan } from "@/server/authz";
import { db } from "@/server/db";
import { ALERT_AT } from "./budget-alert";
import { budgetStatus, businessTimeZone } from "./budget";
import { indexStatus } from "./indexing";
import { loadAiSettings } from "./settings";

/**
 * Admin → AI → Usage (PLAN.md §12.2): this month's spend against the cap, by day, feature and
 * model; tokens; latency; errors; and how far the docs index has got. From ai_call_logs only.
 */

const num = (v: unknown) => Number(v ?? 0);

export async function aiUsage(actor: Actor, now = new Date()) {
  assertCan(actor, "ai.configure");
  const s = await loadAiSettings();
  const budget = await budgetStatus(s, now);
  const since = budget.since;
  const tz = businessTimeZone();

  const [days, features, models, totals, errors, index, triage] = await Promise.all([
    db.$queryRaw<Array<{ day: string; cost: unknown; calls: number }>>`
      SELECT to_char((created_at AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') AS day,
             sum(cost_usd) AS cost, count(*)::int AS calls
      FROM ai_call_logs WHERE created_at >= ${since}
      GROUP BY 1 ORDER BY 1`,
    db.$queryRaw<
      Array<{
        feature: string;
        calls: number;
        cost: unknown;
        input: unknown;
        output: unknown;
        errors: number;
        refusals: number;
        blocked: number;
        p50: unknown;
        p95: unknown;
      }>
    >`
      SELECT feature::text AS feature, count(*)::int AS calls, sum(cost_usd) AS cost,
             sum(input_tokens) AS input, sum(output_tokens) AS output,
             count(*) FILTER (WHERE status = 'ERROR')::int AS errors,
             count(*) FILTER (WHERE status = 'REFUSAL')::int AS refusals,
             count(*) FILTER (WHERE status = 'BUDGET_BLOCKED')::int AS blocked,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE status = 'OK') AS p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE status = 'OK') AS p95
      FROM ai_call_logs WHERE created_at >= ${since}
      GROUP BY 1 ORDER BY sum(cost_usd) DESC, 1`,
    db.$queryRaw<
      Array<{ provider: string; model: string; calls: number; cost: unknown; input: unknown; output: unknown }>
    >`
      SELECT provider::text AS provider, model, count(*)::int AS calls, sum(cost_usd) AS cost,
             sum(input_tokens) AS input, sum(output_tokens) AS output
      FROM ai_call_logs WHERE created_at >= ${since} AND status <> 'BUDGET_BLOCKED'
      GROUP BY 1, 2 ORDER BY sum(cost_usd) DESC, 2`,
    db.aiCallLog.aggregate({
      where: { createdAt: { gte: since } },
      _count: true,
      _sum: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, maskedCount: true },
    }),
    db.aiCallLog.findMany({
      where: { createdAt: { gte: since }, status: { in: ["ERROR", "REFUSAL"] } },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, createdAt: true, feature: true, model: true, status: true, errorCode: true },
    }),
    indexStatus(),
    // Acceptance criterion 3: from the ticket being raised to its suggestions being ready.
    db.$queryRaw<Array<{ n: number; p50: unknown; p95: unknown }>>`
      SELECT count(*)::int AS n,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM s.created_at - t.created_at) * 1000) AS p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM s.created_at - t.created_at) * 1000) AS p95
      FROM ai_suggestions s JOIN tickets t ON t.id = s.ticket_id
      WHERE s.feature = 'TRIAGE' AND s.created_at >= ${since}`,
  ]);

  // Every day of the month (days still to come are empty), so the chart shows the month's progress.
  const byDay = new Map(days.map((d) => [d.day, d]));
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
  const month = fmt.format(since).slice(0, 7);
  const today = fmt.format(now);
  const allDays: Array<{ day: string; costUsd: number; calls: number; future: boolean }> = [];
  for (let t = since.getTime() + 12 * 3600_000; ; t += 86_400_000) {
    const day = fmt.format(new Date(t));
    if (!day.startsWith(month)) break;
    if (allDays.at(-1)?.day === day) continue;
    const row = byDay.get(day);
    allDays.push({ day, costUsd: num(row?.cost), calls: row?.calls ?? 0, future: day > today });
  }

  return {
    budget: { ...budget, alertAt: ALERT_AT },
    days: allDays,
    features: features.map((f) => ({
      feature: f.feature,
      calls: f.calls,
      costUsd: num(f.cost),
      inputTokens: num(f.input),
      outputTokens: num(f.output),
      errors: f.errors,
      refusals: f.refusals,
      blocked: f.blocked,
      p50Ms: f.p50 == null ? null : Math.round(num(f.p50)),
      p95Ms: f.p95 == null ? null : Math.round(num(f.p95)),
    })),
    models: models.map((m) => ({
      provider: m.provider,
      model: m.model,
      calls: m.calls,
      costUsd: num(m.cost),
      inputTokens: num(m.input),
      outputTokens: num(m.output),
    })),
    totals: {
      calls: totals._count,
      inputTokens: totals._sum.inputTokens ?? 0,
      outputTokens: totals._sum.outputTokens ?? 0,
      cacheReadTokens: totals._sum.cacheReadTokens ?? 0,
      cacheWriteTokens: totals._sum.cacheWriteTokens ?? 0,
      masked: totals._sum.maskedCount ?? 0,
    },
    errors,
    index,
    triage: {
      tickets: triage[0]?.n ?? 0,
      p50Ms: triage[0]?.p50 == null ? null : Math.round(num(triage[0].p50)),
      p95Ms: triage[0]?.p95 == null ? null : Math.round(num(triage[0].p95)),
    },
  };
}
export type AiUsage = Awaited<ReturnType<typeof aiUsage>>;
