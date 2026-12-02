import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Check, X } from "lucide-react";
import { getEvalRun } from "@/features/ai/evaluation";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { can } from "@/server/authz";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Evaluation results" };

const pct = (v: unknown) => (v == null ? "—" : `${Math.round(Number(v) * 100)}%`);

/** One evaluation run: each question and ticket, where its page ranked, and what came up instead. */
export default async function EvalRunPage({ params }: PageProps<"/reports/evaluation/[run]">) {
  const actor = await requireActor();
  if (!can(actor, "ai.evaluation")) notFound();
  const { run: runId } = await params;
  let data;
  try {
    data = await getEvalRun(actor, runId);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const { run, results } = data;
  const models = run.models as Record<string, string>;
  const prompts = run.promptVersions as Record<string, string>;
  const missed = results.filter((r) => r.expected && (r.rank === null || r.rank > 5));

  return (
    <main className="mx-auto grid w-full max-w-5xl gap-6 p-6">
      <div>
        <Link href="/reports/evaluation" className="text-muted-foreground text-sm hover:underline">
          ← AI evaluation
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">Evaluation results</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          {formatDateTime(run.startedAt)} · top 1 {pct(run.hitAt1)} · top 5 {pct(run.hitAt5)} · Ask cites it{" "}
          {pct(run.citedRight)} · tickets top 5 {pct(run.ticketHitAt5)} · ${Number(run.costUsd).toFixed(2)}
        </p>
        <p className="text-muted-foreground text-xs">
          Models: {Object.values(models).join(", ")} · prompts: {Object.values(prompts).join(", ")}
        </p>
      </div>
      {missed.length > 0 && (
        <p className="text-sm">
          {missed.length} missed the top 5. A page may need clearer wording, or the question may name something the page
          doesn&apos;t say.
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] text-left text-sm" data-testid="eval-results">
          <thead className="text-muted-foreground border-b text-xs">
            <tr>
              <th className="py-1.5 pr-3 font-medium">Question or ticket</th>
              <th className="py-1.5 pr-3 font-medium">Expected page</th>
              <th className="py-1.5 pr-3 text-right font-medium">Rank</th>
              <th className="py-1.5 pr-3 font-medium">Ask cited it</th>
              <th className="py-1.5 font-medium">Top results</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r) => (
              <tr key={r.id} className="border-b align-top last:border-0">
                <td className="py-1.5 pr-3">
                  {r.kind === "ticket" && <span className="text-muted-foreground text-xs">Ticket · </span>}
                  {r.text}
                </td>
                <td className="py-1.5 pr-3">
                  {r.expected ? (
                    <a href={r.expected.url} className="underline">
                      {r.expected.title}
                    </a>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td
                  className={cn(
                    "py-1.5 pr-3 text-right tabular-nums",
                    r.expected && (r.rank === null || r.rank > 5) && "text-danger font-medium",
                  )}
                >
                  {r.rank ?? (r.expected ? "not found" : "—")}
                </td>
                <td className="py-1.5 pr-3">
                  {r.citedExpected === true ? (
                    <span className="inline-flex items-center gap-1">
                      <Check className="size-3.5" aria-hidden /> Yes
                    </span>
                  ) : r.citedExpected === false ? (
                    <span className="inline-flex items-center gap-1">
                      <X className="size-3.5" aria-hidden /> No
                    </span>
                  ) : (
                    <span className="text-muted-foreground" title={r.detail?.error}>
                      —
                    </span>
                  )}
                </td>
                <td className="py-1.5 text-xs">
                  <ol className="list-decimal pl-4">
                    {r.top.map((p) => (
                      <li key={p.id}>
                        <a href={p.url} className="hover:underline">
                          {p.title}
                        </a>
                      </li>
                    ))}
                  </ol>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
