import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { RestoreButton } from "@/features/docs/components/revision-buttons";
import { listRevisions } from "@/features/docs/service/revisions";
import { getPageBySlug } from "@/features/docs/service/tree";
import { bookUrl, pageUrl } from "@/features/docs/urls";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Page history" };

const STATE: Record<string, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  PUBLISHED: { label: "published", variant: "secondary" },
  IN_REVIEW: { label: "in review", variant: "default" },
  DRAFT: { label: "draft", variant: "outline" },
  REJECTED: { label: "rejected", variant: "destructive" },
  SUPERSEDED: { label: "superseded", variant: "outline" },
};

export default async function HistoryPage({ params }: PageProps<"/books/[book]/page/[page]/history">) {
  const actor = await requireActor();
  const { book: bookSlug, page: slug } = await params;
  const data = await getPageBySlug(actor, bookSlug, slug);
  if (!data) notFound();
  const { book, page } = data;
  const revisions = await listRevisions(actor, page.id);
  const canRestore = await can(actor, "update", { type: "PAGE", id: page.id });
  const base = `${pageUrl(book.slug, page.slug)}/history`;
  return (
    <main className="grid max-w-5xl gap-4 py-6">
      <Breadcrumbs
        items={[
          { label: book.name, href: bookUrl(book.slug) },
          { label: page.title, href: pageUrl(book.slug, page.slug) },
          { label: "History" },
        ]}
      />
      <h1 className="text-xl font-semibold">History: {page.title}</h1>
      <form action={`${base}/compare`} className="grid gap-2">
        <table className="text-sm" data-testid="revision-list">
          <thead>
            <tr className="text-muted-foreground text-left">
              <th className="py-2 pr-2 font-medium">Old</th>
              <th className="py-2 pr-2 font-medium">New</th>
              <th className="py-2 font-medium">Version</th>
              <th className="py-2 font-medium">Author</th>
              <th className="py-2 font-medium">Saved</th>
              <th className="py-2 font-medium">Summary</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {revisions.map((r, i) => (
              <tr key={r.id} className="border-t align-top">
                <td className="py-2 pr-2">
                  <input
                    type="radio"
                    name="a"
                    value={r.id}
                    defaultChecked={i === 1}
                    aria-label={`Compare from version ${r.version}`}
                  />
                </td>
                <td className="py-2 pr-2">
                  <input
                    type="radio"
                    name="b"
                    value={r.id}
                    defaultChecked={i === 0}
                    aria-label={`Compare to version ${r.version}`}
                  />
                </td>
                <td className="py-2">
                  <Link href={`${base}/${r.id}`} className="font-medium hover:underline">
                    v{r.version}
                  </Link>{" "}
                  <Badge variant={STATE[r.state]?.variant ?? "outline"}>{STATE[r.state]?.label ?? r.state}</Badge>
                  {page.publishedRevisionId === r.id && <Badge className="ml-1">live</Badge>}
                </td>
                <td className="py-2">{r.author.name}</td>
                <td className="py-2">{formatDateTime(r.createdAt)}</td>
                <td className="py-2">
                  {r.summary}
                  {r.reviewComment && <div className="text-muted-foreground text-xs">Review: {r.reviewComment}</div>}
                </td>
                <td className="py-2 text-right">
                  {canRestore && page.publishedRevisionId !== r.id && (
                    <RestoreButton pageId={page.id} revisionId={r.id} version={r.version} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {revisions.length > 1 && (
          <div>
            <Button type="submit" variant="secondary">
              Compare selected versions
            </Button>
          </div>
        )}
      </form>
    </main>
  );
}
