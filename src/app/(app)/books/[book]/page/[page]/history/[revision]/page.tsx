import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { DocContent } from "@/features/docs/components/doc-content";
import { getRevision } from "@/features/docs/service/revisions";
import { getPageBySlug } from "@/features/docs/service/tree";
import { bookUrl, pageUrl } from "@/features/docs/urls";
import { formatDateTime } from "@/lib/format";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Page version" };

export default async function RevisionPage({ params }: PageProps<"/books/[book]/page/[page]/history/[revision]">) {
  const actor = await requireActor();
  const { book: bookSlug, page: slug, revision: revisionId } = await params;
  const data = await getPageBySlug(actor, bookSlug, slug);
  if (!data) notFound();
  const rev = await getRevision(actor, data.page.id, revisionId).catch((e) =>
    e instanceof NotFoundError ? null : Promise.reject(e),
  );
  if (!rev) notFound();
  const base = pageUrl(data.book.slug, data.page.slug);
  return (
    <main className="grid max-w-4xl gap-4 py-6">
      <Breadcrumbs
        items={[
          { label: data.book.name, href: bookUrl(data.book.slug) },
          { label: data.page.title, href: base },
          { label: "History", href: `${base}/history` },
          { label: `v${rev.version}` },
        ]}
      />
      <div className="bg-muted rounded-md px-3 py-2 text-sm">
        Version {rev.version} ({rev.state.toLowerCase().replace("_", " ")}) by {rev.author.name},{" "}
        {formatDateTime(rev.createdAt)}
        {rev.summary ? `: ${rev.summary}` : ""}
      </div>
      <h1 className="text-3xl font-semibold">{rev.title}</h1>
      <div className="pl-6">
        <DocContent html={rev.html} testId="revision-content" />
      </div>
    </main>
  );
}
