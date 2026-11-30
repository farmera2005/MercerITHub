import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { DiffView } from "@/features/docs/components/diff-view";
import { ReviewButtons } from "@/features/docs/components/revision-buttons";
import { diffDocs } from "@/features/docs/content/diff";
import { EMPTY_DOC, type PMDoc } from "@/features/docs/content/types";
import { pageUrl } from "@/features/docs/urls";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Review" };

export default async function ReviewPage({ params }: PageProps<"/reviews/[revision]">) {
  const actor = await requireActor();
  if (!can(actor, "docs.review")) notFound();
  const { revision: id } = await params;
  const rev = await db.pageRevision.findUnique({
    where: { id },
    include: { author: { select: { name: true } }, page: { include: { book: true, publishedRevision: true } } },
  });
  if (!rev || rev.page.deletedAt || !(await can(actor, "view", { type: "PAGE", id: rev.pageId }))) notFound();
  const live = rev.page.publishedRevision;
  const rows = await diffDocs(
    (live?.contentJson ?? EMPTY_DOC) as unknown as PMDoc,
    rev.contentJson as unknown as PMDoc,
  );
  return (
    <main className="mx-auto grid max-w-screen-xl gap-4 p-6">
      <Breadcrumbs items={[{ label: "Reviews", href: "/reviews" }, { label: rev.title }]} />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold">Review: {rev.title}</h1>
        <Link href={pageUrl(rev.page.book.slug, rev.page.slug)} className="text-sm underline">
          Open the live page
        </Link>
      </div>
      <p className="text-muted-foreground text-sm">
        v{rev.version} by {rev.author.name}, {formatDateTime(rev.submittedAt ?? rev.createdAt)}
        {rev.summary ? `: ${rev.summary}` : ""}
      </p>
      {rev.state === "IN_REVIEW" ? (
        <ReviewButtons revisionId={rev.id} />
      ) : (
        <p className="text-sm">This version is {rev.state.toLowerCase().replace("_", " ")}; nothing to review.</p>
      )}
      <DiffView
        rows={rows}
        leftLabel={live ? `Live (v${live.version})` : "Not published yet"}
        rightLabel={`Proposed (v${rev.version})`}
      />
    </main>
  );
}
