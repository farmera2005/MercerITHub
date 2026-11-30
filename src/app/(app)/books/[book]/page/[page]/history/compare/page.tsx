import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { DiffView } from "@/features/docs/components/diff-view";
import { diffDocs } from "@/features/docs/content/diff";
import type { PMDoc } from "@/features/docs/content/types";
import { getRevision } from "@/features/docs/service/revisions";
import { getPageBySlug } from "@/features/docs/service/tree";
import { bookUrl, pageUrl } from "@/features/docs/urls";
import { formatDateTime } from "@/lib/format";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Compare versions" };

export default async function ComparePage({
  params,
  searchParams,
}: PageProps<"/books/[book]/page/[page]/history/compare">) {
  const actor = await requireActor();
  const { book: bookSlug, page: slug } = await params;
  const { a, b } = await searchParams;
  const data = await getPageBySlug(actor, bookSlug, slug);
  if (!data || typeof a !== "string" || typeof b !== "string") notFound();
  const [ra, rb] = await Promise.all([getRevision(actor, data.page.id, a), getRevision(actor, data.page.id, b)]).catch(
    (e) => (e instanceof NotFoundError ? [null, null] : Promise.reject(e)),
  );
  if (!ra || !rb) notFound();
  const [older, newer] = ra.version <= rb.version ? [ra, rb] : [rb, ra];
  const rows = await diffDocs(older.contentJson as unknown as PMDoc, newer.contentJson as unknown as PMDoc);
  const base = pageUrl(data.book.slug, data.page.slug);
  return (
    <main className="grid gap-4 py-6">
      <Breadcrumbs
        items={[
          { label: data.book.name, href: bookUrl(data.book.slug) },
          { label: data.page.title, href: base },
          { label: "History", href: `${base}/history` },
          { label: `v${older.version} → v${newer.version}` },
        ]}
      />
      <h1 className="text-xl font-semibold">
        Compare v{older.version} and v{newer.version}
      </h1>
      {older.title !== newer.title && (
        <p className="text-sm">
          Title: <del className="text-danger">{older.title}</del> → <ins>{newer.title}</ins>
        </p>
      )}
      <DiffView
        rows={rows}
        leftLabel={`v${older.version} · ${older.author.name} · ${formatDateTime(older.createdAt)}`}
        rightLabel={`v${newer.version} · ${newer.author.name} · ${formatDateTime(newer.createdAt)}`}
      />
    </main>
  );
}
