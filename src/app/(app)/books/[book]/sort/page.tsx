import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { SortBook, type SortItem } from "@/features/docs/components/sort-book";
import { getBook } from "@/features/docs/service/tree";
import { bookUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Sort book" };

export default async function SortBookPage({ params }: PageProps<"/books/[book]/sort">) {
  const actor = await requireActor();
  const data = await getBook(actor, (await params).book);
  if (!data || !(await can(actor, "update", { type: "BOOK", id: data.book.id }))) notFound();
  const items: SortItem[] = data.tree.flatMap((n) =>
    n.type === "CHAPTER"
      ? [
          { type: "CHAPTER" as const, id: n.id, label: n.name, inChapter: false },
          ...n.pages.map((p) => ({ type: "PAGE" as const, id: p.id, label: p.title, inChapter: true })),
        ]
      : [{ type: "PAGE" as const, id: n.id, label: n.title, inChapter: false }],
  );
  return (
    <main className="grid max-w-3xl gap-4 py-6">
      <Breadcrumbs items={[{ label: data.book.name, href: bookUrl(data.book.slug) }, { label: "Sort" }]} />
      <h1 className="text-xl font-semibold">Sort {data.book.name}</h1>
      <p className="text-muted-foreground text-sm">
        Drag items (or use the arrows) to reorder. Indented pages belong to the chapter above them. To move a page or
        chapter to another book, use its Move / Edit action.
      </p>
      <SortBook bookId={data.book.id} initial={items} />
    </main>
  );
}
