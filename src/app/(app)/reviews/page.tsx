import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { reviewQueue } from "@/features/docs/service/revisions";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Reviews" };

export default async function ReviewsPage() {
  const actor = await requireActor();
  if (!can(actor, "docs.review")) notFound();
  const queue = await reviewQueue(actor);
  return (
    <main className="mx-auto grid max-w-4xl gap-4 p-6">
      <h1 className="text-2xl font-semibold">Waiting for review</h1>
      <ul className="grid gap-2" data-testid="review-queue">
        {queue.map((r) => (
          <li key={r.id} className="rounded-lg border p-3">
            <Link href={`/reviews/${r.id}`} className="font-medium hover:underline">
              {r.title}
            </Link>
            <span className="text-muted-foreground text-sm">
              {" "}
              · {r.page.book.name} · v{r.version} by {r.author.name}, {formatDateTime(r.submittedAt ?? r.createdAt)}
              {r.page.publishedRevisionId ? " · edit to a published page" : " · new page"}
            </span>
            {r.summary && <p className="text-sm">{r.summary}</p>}
          </li>
        ))}
        {queue.length === 0 && <li className="text-muted-foreground">Nothing is waiting for review.</li>}
      </ul>
    </main>
  );
}
