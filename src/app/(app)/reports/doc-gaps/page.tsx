import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { docGaps } from "@/features/ai/doc-gaps";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Doc gaps" };

/** Questions the docs didn't answer (PLAN.md §12.2), most asked first. */
export default async function DocGapsPage() {
  const actor = await requireActor();
  if (!can(actor, "ai.docGaps")) notFound();
  const gaps = await docGaps(actor);
  return (
    <main className="mx-auto grid w-full max-w-4xl gap-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Doc gaps</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Questions from Ask the docs in the last 90 days that the docs didn&apos;t cover, or whose answer was marked
          not helpful. Similar questions are grouped, most asked first. See also the{" "}
          <Link href="/reports/digest" className="text-primary hover:underline">
            weekly digest
          </Link>{" "}
          and the{" "}
          <Link href="/reports/evaluation" className="text-primary hover:underline">
            AI evaluation
          </Link>
          .
        </p>
      </div>
      {gaps.length === 0 && <p className="text-muted-foreground">No gaps yet.</p>}
      <ul className="grid gap-4">
        {gaps.map((g) => (
          <li key={g.questions[0]!.id} className="rounded-lg border p-4" data-testid="doc-gap">
            <div className="flex flex-wrap items-baseline gap-3">
              <span className="font-medium">{g.title}</span>
              <span className="text-muted-foreground text-sm">
                asked {g.count} time{g.count === 1 ? "" : "s"}
                {g.notCovered > 0 && ` · ${g.notCovered} not covered`}
                {g.notHelpful > 0 && ` · ${g.notHelpful} not helpful`}
              </span>
              <Link
                href={`/search?q=${encodeURIComponent(g.title)}`}
                className="text-primary ml-auto text-sm hover:underline"
              >
                See what the docs have
              </Link>
            </div>
            {g.questions.length > 1 && (
              <ul className="text-muted-foreground mt-3 grid gap-1 border-t pt-3 text-sm">
                {g.questions.map((q) => (
                  <li key={q.id}>
                    &ldquo;{q.question}&rdquo;{" "}
                    <span className="text-xs">
                      · {q.by} · {formatDateTime(q.at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}
