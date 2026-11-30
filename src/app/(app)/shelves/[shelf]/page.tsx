import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { BookOpen, Pencil, Plus, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { DeleteButton } from "@/features/docs/components/delete-button";
import { FavoriteButton } from "@/features/docs/components/favorite-button";
import { TagList } from "@/features/docs/components/tag-list";
import { getTags } from "@/features/docs/service/metadata";
import { isFavorite } from "@/features/docs/service/personal";
import { getShelf, resolveOldSlug } from "@/features/docs/service/tree";
import { bookUrl, shelfUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Shelf" };

export default async function ShelfPage({ params }: PageProps<"/shelves/[shelf]">) {
  const actor = await requireActor();
  const { shelf: slug } = await params;
  const data = await getShelf(actor, slug);
  if (!data) {
    const moved = await resolveOldSlug(actor, "SHELF", slug);
    if (moved) redirect(shelfUrl(moved.slug));
    notFound();
  }
  const { shelf, books } = data;
  const [canAddBook, fav, tags] = await Promise.all([
    can(actor, "create", { type: "SHELF", id: shelf.id }),
    isFavorite(actor, "SHELF", shelf.id),
    getTags("SHELF", shelf.id),
  ]);
  const manage = can(actor, "docs.manageShelves");
  return (
    <main className="mx-auto grid max-w-screen-xl gap-6 p-6">
      <Breadcrumbs items={[{ label: "Shelves", href: "/shelves" }, { label: shelf.name }]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{shelf.name}</h1>
          {shelf.description && <p className="text-muted-foreground mt-1 max-w-3xl">{shelf.description}</p>}
          <div className="mt-2">
            <TagList tags={tags} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <FavoriteButton type="SHELF" id={shelf.id} initial={fav} />
          {canAddBook && (
            <Button asChild size="sm">
              <Link href={`/books/new?shelf=${shelf.id}`}>
                <Plus /> New book
              </Link>
            </Button>
          )}
          {manage && (
            <Button asChild variant="ghost" size="sm">
              <Link href={`${shelfUrl(shelf.slug)}/edit`}>
                <Pencil /> Edit
              </Link>
            </Button>
          )}
          {can(actor, "docs.managePermissions") && (
            <Button asChild variant="ghost" size="sm">
              <Link href={`${shelfUrl(shelf.slug)}/permissions`}>
                <Shield /> Permissions
              </Link>
            </Button>
          )}
          {manage && <DeleteButton type="SHELF" id={shelf.id} name={shelf.name} returnTo="/shelves" />}
        </div>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="book-list">
        {books.map((b) => (
          <li key={b.id}>
            <Link
              href={`${bookUrl(b.slug)}?shelf=${shelf.slug}`}
              className="hover:bg-accent/40 grid h-full gap-1 rounded-lg border p-4"
            >
              <span className="flex items-center gap-2 font-medium">
                <BookOpen className="text-primary size-4" aria-hidden />
                {b.name}
              </span>
              {b.description && <span className="text-muted-foreground line-clamp-2 text-sm">{b.description}</span>}
            </Link>
          </li>
        ))}
      </ul>
      {books.length === 0 && <p className="text-muted-foreground">No books on this shelf yet.</p>}
    </main>
  );
}
