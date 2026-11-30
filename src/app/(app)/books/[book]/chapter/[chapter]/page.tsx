import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { FilePlus, Pencil, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { DeleteButton } from "@/features/docs/components/delete-button";
import { FavoriteButton } from "@/features/docs/components/favorite-button";
import { ExportMenu } from "@/features/docs/export/export-menu";
import { StatusBadge } from "@/features/docs/components/status-badge";
import { TagList } from "@/features/docs/components/tag-list";
import { getTags } from "@/features/docs/service/metadata";
import { isFavorite } from "@/features/docs/service/personal";
import { getChapter, resolveOldSlug } from "@/features/docs/service/tree";
import { bookUrl, chapterUrl, pageUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Chapter" };

export default async function ChapterPage({ params }: PageProps<"/books/[book]/chapter/[chapter]">) {
  const actor = await requireActor();
  const { book: bookSlug, chapter: slug } = await params;
  const data = await getChapter(actor, bookSlug, slug);
  if (!data) {
    const moved = await resolveOldSlug(actor, "CHAPTER", slug, bookSlug);
    if (moved?.bookSlug) redirect(chapterUrl(moved.bookSlug, moved.slug));
    notFound();
  }
  const { book, chapter, pages } = data;
  const ref = { type: "CHAPTER" as const, id: chapter.id };
  const [canCreate, canUpdate, canDelete, fav, tags] = await Promise.all([
    can(actor, "create", ref),
    can(actor, "update", ref),
    can(actor, "delete", ref),
    isFavorite(actor, "CHAPTER", chapter.id),
    getTags("CHAPTER", chapter.id),
  ]);
  return (
    <main className="grid max-w-4xl gap-6 py-6">
      <Breadcrumbs items={[{ label: book.name, href: bookUrl(book.slug) }, { label: chapter.name }]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{chapter.name}</h1>
          {chapter.description && <p className="text-muted-foreground mt-1">{chapter.description}</p>}
          <div className="mt-2">
            <TagList tags={tags} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <FavoriteButton type="CHAPTER" id={chapter.id} initial={fav} />
          <ExportMenu type="CHAPTER" id={chapter.id} />
          {canCreate && (
            <Button asChild size="sm">
              <Link href={`${bookUrl(book.slug)}/page/new?chapter=${chapter.id}`}>
                <FilePlus /> New page
              </Link>
            </Button>
          )}
          {canUpdate && (
            <Button asChild variant="ghost" size="sm">
              <Link href={`${chapterUrl(book.slug, chapter.slug)}/edit`}>
                <Pencil /> Edit
              </Link>
            </Button>
          )}
          {can(actor, "docs.managePermissions") && (
            <Button asChild variant="ghost" size="sm">
              <Link href={`${chapterUrl(book.slug, chapter.slug)}/permissions`}>
                <Shield /> Permissions
              </Link>
            </Button>
          )}
          {canDelete && (
            <DeleteButton type="CHAPTER" id={chapter.id} name={chapter.name} returnTo={bookUrl(book.slug)} />
          )}
        </div>
      </div>
      <ul className="grid gap-2">
        {pages.map((p) => (
          <li key={p.id} className="rounded-lg border p-3">
            <Link href={pageUrl(book.slug, p.slug)} className="hover:underline">
              {p.title}
            </Link>
            <span className="ml-2 inline-flex gap-1">
              <StatusBadge
                status={p.status}
                editInReview={p.status === "PUBLISHED" && !!p.pendingRevisionId}
                isSensitive={p.isSensitive}
              />
            </span>
          </li>
        ))}
      </ul>
      {pages.length === 0 && <p className="text-muted-foreground">No pages in this chapter yet.</p>}
    </main>
  );
}
