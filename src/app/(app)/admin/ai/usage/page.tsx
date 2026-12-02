import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AlertTriangle, OctagonX } from "lucide-react";
import { SpendChart } from "@/features/ai/components/spend-chart";
import { modelName } from "@/features/ai/schemas";
import { aiUsage } from "@/features/ai/usage";
import { formatDate, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "AI usage" };

const FEATURES: Record<string, string> = {
  ASK: "Ask the docs",
  TRIAGE: "Triage",
  DUPLICATES: "Duplicates",
  SUMMARY: "Summaries",
  RECOMMENDATION: "Draft a fix",
  DRAFT_REPLY: "Draft a reply",
  KB_DRAFT: "KB drafts",
  DIGEST: "Weekly digest",
  TEAMS_INTAKE: "Teams intake",
  EMBEDDING: "Embeddings (search)",
  EVAL: "Evaluation",
  CHECK: "Key check",
};
const usd = (v: number) => (v > 0 && v < 0.01 ? "under $0.01" : `$${v.toFixed(2)}`);
const n = (v: number) => v.toLocaleString("en-US");
const ms = (v: number | null) => (v == null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`);

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

/** Admin → AI → Usage (PLAN.md §12.2): spend against the cap, where it goes, and how it's doing. */
export default async function AiUsagePage() {
  const actor = await requireActor();
  if (!can(actor, "ai.configure")) notFound();
  const u = await aiUsage(actor);
  const b = u.budget;
  const pct = Math.min(100, Math.round(b.ratio * 100));
  const level = b.blocked ? "stopped" : b.ratio >= b.alertAt ? "warning" : "ok";
  const th = "text-muted-foreground py-1.5 pr-3 text-xs font-medium";
  const td = "py-1.5 pr-3 tabular-nums";

  return (
    <div className="grid gap-8">
      <div>
        <h1 className="text-xl font-semibold">AI usage</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          This month so far (since {formatDate(b.since)}), from the AI call log. Costs are worked out from the prices in
          AI settings.
        </p>
      </div>

      <section className="grid gap-2" aria-label="Budget" data-testid="ai-budget">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-base font-semibold">Budget</h2>
          <p className="text-sm tabular-nums">
            <span className="font-semibold">{usd(b.spentUsd)}</span> of {usd(b.capUsd)} ({pct}%)
          </p>
        </div>
        <div
          className="bg-muted h-2.5 w-full max-w-xl overflow-hidden rounded-full"
          role="meter"
          aria-valuemin={0}
          aria-valuemax={b.capUsd}
          aria-valuenow={Number(b.spentUsd.toFixed(2))}
          aria-label="Spend this month"
        >
          <div
            className={cn(
              "h-full rounded-full",
              level === "stopped" ? "bg-danger" : level === "warning" ? "bg-warning" : "bg-chart-spend",
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
        {level === "warning" && (
          <p className="text-warning flex items-center gap-1.5 text-sm">
            <AlertTriangle className="size-4" aria-hidden /> Over {Math.round(b.alertAt * 100)}%: Admins have been
            alerted. At 100%, Claude features pause until the 1st.
          </p>
        )}
        {level === "stopped" && (
          <p className="text-danger flex items-center gap-1.5 text-sm" data-testid="ai-budget-stopped">
            <OctagonX className="size-4" aria-hidden /> Budget reached: Ask, triage, drafts and summaries are paused
            until the 1st, or until you raise the budget in AI settings. Search keeps working.
          </p>
        )}
      </section>

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-5" aria-label="Totals">
        <Tile label="Calls" value={n(u.totals.calls)} />
        <Tile label="Input tokens" value={n(u.totals.inputTokens)} />
        <Tile label="Output tokens" value={n(u.totals.outputTokens)} />
        <Tile label="Cached tokens read" value={n(u.totals.cacheReadTokens)} />
        <Tile label="Secrets masked" value={n(u.totals.masked)} />
      </section>

      <section className="grid gap-2">
        <h2 className="text-base font-semibold">Spend per day</h2>
        <SpendChart days={u.days} />
      </section>

      <section className="grid gap-2 overflow-x-auto">
        <h2 className="text-base font-semibold">By feature</h2>
        <table className="w-full min-w-[40rem] text-left text-sm" data-testid="ai-usage-features">
          <thead className="border-b">
            <tr>
              <th className={th}>Feature</th>
              <th className={cn(th, "text-right")}>Calls</th>
              <th className={cn(th, "text-right")}>Spend</th>
              <th className={cn(th, "text-right")}>Tokens in / out</th>
              <th className={cn(th, "text-right")}>Latency p50 / p95</th>
              <th className={cn(th, "text-right")}>Errors</th>
              <th className={cn(th, "text-right")}>Declined</th>
              <th className={cn(th, "text-right")}>Over budget</th>
            </tr>
          </thead>
          <tbody>
            {u.features.length === 0 && (
              <tr>
                <td colSpan={8} className="text-muted-foreground py-3">
                  No calls this month.
                </td>
              </tr>
            )}
            {u.features.map((f) => (
              <tr key={f.feature} className="border-b last:border-0">
                <td className="py-1.5 pr-3">{FEATURES[f.feature] ?? f.feature}</td>
                <td className={cn(td, "text-right")}>{n(f.calls)}</td>
                <td className={cn(td, "text-right")}>{usd(f.costUsd)}</td>
                <td className={cn(td, "text-right")}>
                  {n(f.inputTokens)} / {n(f.outputTokens)}
                </td>
                <td className={cn(td, "text-right")}>
                  {ms(f.p50Ms)} / {ms(f.p95Ms)}
                </td>
                <td className={cn(td, "text-right", f.errors > 0 && "text-danger")}>{f.errors}</td>
                <td className={cn(td, "text-right")}>{f.refusals}</td>
                <td className={cn(td, "text-right")}>{f.blocked}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-sm" data-testid="ai-triage-time">
          Triage, from a ticket being raised to its suggestions being ready:{" "}
          {u.triage.tickets ? (
            <span className={cn("tabular-nums", (u.triage.p95Ms ?? 0) > 15_000 && "text-warning font-medium")}>
              {ms(u.triage.p50Ms)} typical, {ms(u.triage.p95Ms)} for 95% of {n(u.triage.tickets)} tickets
            </span>
          ) : (
            <span className="text-muted-foreground">no tickets yet this month</span>
          )}
          <span className="text-muted-foreground"> (target: within 15 s).</span>
        </p>
      </section>

      <section className="grid gap-2 overflow-x-auto">
        <h2 className="text-base font-semibold">By model</h2>
        <table className="w-full min-w-[30rem] text-left text-sm">
          <thead className="border-b">
            <tr>
              <th className={th}>Model</th>
              <th className={cn(th, "text-right")}>Calls</th>
              <th className={cn(th, "text-right")}>Spend</th>
              <th className={cn(th, "text-right")}>Tokens in / out</th>
            </tr>
          </thead>
          <tbody>
            {u.models.map((m) => (
              <tr key={`${m.provider}:${m.model}`} className="border-b last:border-0">
                <td className="py-1.5 pr-3">{modelName(m.model)}</td>
                <td className={cn(td, "text-right")}>{n(m.calls)}</td>
                <td className={cn(td, "text-right")}>{usd(m.costUsd)}</td>
                <td className={cn(td, "text-right")}>
                  {n(m.inputTokens)} / {n(m.outputTokens)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="grid gap-2">
        <h2 className="text-base font-semibold">Recent errors</h2>
        {u.errors.length === 0 ? (
          <p className="text-muted-foreground text-sm">None this month.</p>
        ) : (
          <ul className="grid gap-1 text-sm">
            {u.errors.map((e) => (
              <li key={e.id}>
                <span className="text-muted-foreground">{formatDateTime(e.createdAt)}</span> ·{" "}
                {FEATURES[e.feature] ?? e.feature} · {modelName(e.model)} ·{" "}
                {e.status === "REFUSAL" ? "declined" : `error ${e.errorCode ?? ""}`}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grid gap-1 text-sm" data-testid="ai-index">
        <h2 className="text-base font-semibold">Docs index</h2>
        <p>
          {n(u.index.pages)} pages in {n(u.index.chunks)} chunks; {n(u.index.embedded)} of {n(u.index.chunks)} embedded
          for meaning search. Sensitive pages are never indexed.
        </p>
        {u.index.last?.at && (
          <p className="text-muted-foreground text-xs">
            Last full index {formatDateTime(u.index.last.at)}
            {u.index.last.pages != null && <> ({n(u.index.last.pages)} pages)</>}.
          </p>
        )}
      </section>
    </div>
  );
}
