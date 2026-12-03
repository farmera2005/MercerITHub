import { notFound, redirect } from "next/navigation";
import { BookTree } from "@/features/docs/components/book-tree";
import { getBook, resolveOldSlug } from "@/features/docs/service/tree";
import { bookUrl } from "@/features/docs/urls";
import { requireActor } from "@/server/session";

/**
 * Book-scoped pages: book tree on the left, next to the main menu, from the extra-large breakpoint
 * (below it the page gets the room; the breadcrumbs lead back to the book).
 */
export default async function BookLayout({ children, params }: LayoutProps<"/books/[book]">) {
  const actor = await requireActor();
  const { book: slug } = await params;
  const data = await getBook(actor, slug);
  if (!data) {
    const moved = await resolveOldSlug(actor, "BOOK", slug);
    if (moved) redirect(bookUrl(moved.slug));
    notFound();
  }
  return (
    <div className="mx-auto flex max-w-screen-2xl gap-6 px-4">
      <aside className="no-print sticky top-14 hidden max-h-[calc(100dvh-3.5rem)] w-64 shrink-0 overflow-y-auto py-6 xl:block">
        <BookTree book={data.book} tree={data.tree} />
      </aside>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
