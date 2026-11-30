import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { feedbackReport } from "@/features/docs/service/metadata";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Page feedback" };

/** "Was this helpful?" results: least helpful pages first, with comments. */
export default async function FeedbackReportPage() {
  const actor = await requireActor();
  if (!can(actor, "docs.review")) notFound();
  const rows = await feedbackReport(actor);
  return (
    <main className="mx-auto grid w-full max-w-4xl gap-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Page feedback</h1>
        <p className="text-muted-foreground mt-1 text-sm">Pages with the most &ldquo;not helpful&rdquo; votes first.</p>
      </div>
      {rows.length === 0 && <p className="text-muted-foreground">No feedback yet.</p>}
      <ul className="grid gap-4">
        {rows.map((r) => (
          <li key={r.page.id} className="rounded-lg border p-4" data-testid="feedback-row">
            <div className="flex flex-wrap items-center gap-3">
              <Link href={r.url} className="font-medium hover:underline">
                {r.page.title}
              </Link>
              <span className="text-muted-foreground text-sm">{r.page.book.name}</span>
              <span className="ml-auto flex items-center gap-3 text-sm">
                <span className="flex items-center gap-1" title="Helpful">
                  <ThumbsUp className="size-4" aria-label="Helpful" /> {r.helpful}
                </span>
                <span className="text-destructive flex items-center gap-1" title="Not helpful">
                  <ThumbsDown className="size-4" aria-label="Not helpful" /> {r.notHelpful}
                </span>
              </span>
            </div>
            {r.comments.length > 0 && (
              <ul className="mt-3 grid gap-2 border-t pt-3 text-sm">
                {r.comments.slice(0, 10).map((c, i) => (
                  <li key={i} className="grid gap-0.5">
                    <span className="text-muted-foreground text-xs">
                      {c.by} · {c.helpful ? "helpful" : "not helpful"} · {formatDateTime(c.at)}
                    </span>
                    <span className="whitespace-pre-wrap">{c.comment}</span>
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
