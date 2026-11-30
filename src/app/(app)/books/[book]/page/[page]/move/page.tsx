import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { movePageAction } from "@/features/docs/actions";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EntityForm } from "@/features/docs/components/entity-form";
import { getBookTree, getPageBySlug, listBooks } from "@/features/docs/service/tree";
import { bookUrl, pageUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Move page" };

export default async function MovePagePage({ params }: PageProps<"/books/[book]/page/[page]/move">) {
  const actor = await requireActor();
  const { book: bookSlug, page: slug } = await params;
  const data = await getPageBySlug(actor, bookSlug, slug);
  if (!data || !(await can(actor, "update", { type: "PAGE", id: data.page.id }))) notFound();
  const { book, page } = data;
  // Targets: "bookId|" (top of a book) or "bookId|chapterId", wherever the actor may create pages.
  const options: Array<{ id: string; name: string }> = [];
  for (const b of await listBooks(actor)) {
    if (await can(actor, "create", { type: "BOOK", id: b.id })) options.push({ id: `${b.id}|`, name: b.name });
    for (const n of await getBookTree(actor, b.id)) {
      if (n.type === "CHAPTER" && (await can(actor, "create", { type: "CHAPTER", id: n.id }))) {
        options.push({ id: `${b.id}|${n.id}`, name: `${b.name} › ${n.name}` });
      }
    }
  }
  const pageId = page.id;
  async function submit(v: { parentId?: string }) {
    "use server";
    const [toBookId, toChapterId] = (v.parentId ?? "").split("|");
    if (!toBookId) return { ok: false as const, error: "Choose where to move the page." };
    return movePageAction({ id: pageId, toBookId, toChapterId: toChapterId || null });
  }
  return (
    <main className="grid max-w-3xl gap-4 py-6">
      <Breadcrumbs
        items={[
          { label: book.name, href: bookUrl(book.slug) },
          { label: page.title, href: pageUrl(book.slug, page.slug) },
          { label: "Move" },
        ]}
      />
      <h1 className="text-xl font-semibold">Move page</h1>
      <EntityForm
        submit={submit}
        hideName
        initial={{ parentId: `${page.bookId}|${page.chapterId ?? ""}` }}
        parents={{ label: "Move to", emptyLabel: "Choose…", options }}
        submitLabel="Move page"
      />
    </main>
  );
}
