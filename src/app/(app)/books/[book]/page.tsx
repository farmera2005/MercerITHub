import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowUpDown, FilePlus, FolderPlus, Pencil, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { DeleteButton } from "@/features/docs/components/delete-button";
import { FavoriteButton } from "@/features/docs/components/favorite-button";
import { ExportMenu } from "@/features/docs/export/export-menu";
import { StatusBadge } from "@/features/docs/components/status-badge";
import { TagList } from "@/features/docs/components/tag-list";
import { getTags } from "@/features/docs/service/metadata";
import { isFavorite } from "@/features/docs/service/personal";
import { getBook } from "@/features/docs/service/tree";
import { bookUrl, chapterUrl, pageUrl, shelfUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Book" };

export default async function BookPage({ params, searchParams }: PageProps<"/books/[book]">) {
  const actor = await requireActor();
  const data = await getBook(actor, (await params).book);
  if (!data) notFound();
  const { book, shelves, tree } = data;
  const from = (await searchParams).shelf;
  const shelf = shelves.find((s) => s.slug === from) ?? shelves[0];
  const ref = { type: "BOOK" as const, id: book.id };
  const [canCreate, canUpdate, canDelete, fav, tags] = await Promise.all([
    can(actor, "create", ref),
    can(actor, "update", ref),
    can(actor, "delete", ref),
    isFavorite(actor, "BOOK", book.id),
    getTags("BOOK", book.id),
  ]);
  return (
    <main className="grid max-w-4xl gap-6 py-6">
      <Breadcrumbs
        items={[
          { label: "Shelves", href: "/shelves" },
          ...(shelf ? [{ label: shelf.name, href: shelfUrl(shelf.slug) }] : []),
          { label: book.name },
        ]}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{book.name}</h1>
          {book.description && <p className="text-muted-foreground mt-1">{book.description}</p>}
          <div className="mt-2">
            <TagList tags={tags} />
          </div>
          {shelves.length > 1 && (
            <p className="text-muted-foreground mt-1 text-xs">On shelves: {shelves.map((s) => s.name).join(", ")}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <FavoriteButton type="BOOK" id={book.id} initial={fav} />
          <ExportMenu type="BOOK" id={book.id} />
          {canCreate && (
            <>
              <Button asChild size="sm">
                <Link href={`${bookUrl(book.slug)}/page/new`}>
                  <FilePlus /> New page
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href={`${bookUrl(book.slug)}/chapter/new`}>
                  <FolderPlus /> New chapter
                </Link>
              </Button>
            </>
          )}
          {canUpdate && (
            <>
              <Button asChild variant="ghost" size="sm">
                <Link href={`${bookUrl(book.slug)}/sort`}>
                  <ArrowUpDown /> Sort
                </Link>
              </Button>
              <Button asChild variant="ghost" size="sm">
                <Link href={`${bookUrl(book.slug)}/edit`}>
                  <Pencil /> Edit
                </Link>
              </Button>
            </>
          )}
          {can(actor, "docs.managePermissions") && (
            <Button asChild variant="ghost" size="sm">
              <Link href={`${bookUrl(book.slug)}/permissions`}>
                <Shield /> Permissions
              </Link>
            </Button>
          )}
          {canDelete && (
            <DeleteButton
              type="BOOK"
              id={book.id}
              name={book.name}
              returnTo={shelf ? shelfUrl(shelf.slug) : "/books"}
            />
          )}
        </div>
      </div>
      <ol className="grid gap-2" data-testid="book-contents">
        {tree.map((n) =>
          n.type === "CHAPTER" ? (
            <li key={n.id} className="rounded-lg border p-3">
              <Link href={chapterUrl(book.slug, n.slug)} className="font-medium hover:underline">
                {n.name}
              </Link>
              {n.pages.length > 0 && (
                <ul className="mt-2 grid gap-1 pl-4 text-sm">
                  {n.pages.map((p) => (
                    <li key={p.id}>
                      <Link href={pageUrl(book.slug, p.slug)} className="hover:underline">
                        {p.title}
                      </Link>
                      <span className="ml-2 inline-flex gap-1">
                        <StatusBadge status={p.status} editInReview={p.editInReview} isSensitive={p.isSensitive} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ) : (
            <li key={n.id} className="rounded-lg border p-3">
              <Link href={pageUrl(book.slug, n.slug)} className="hover:underline">
                {n.title}
              </Link>
              <span className="ml-2 inline-flex gap-1">
                <StatusBadge status={n.status} editInReview={n.editInReview} isSensitive={n.isSensitive} />
              </span>
            </li>
          ),
        )}
      </ol>
      {tree.length === 0 && <p className="text-muted-foreground">This book is empty.</p>}
    </main>
  );
}
