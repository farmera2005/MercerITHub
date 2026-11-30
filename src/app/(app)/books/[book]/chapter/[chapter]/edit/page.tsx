import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { moveChapterAction, updateChapterAction } from "@/features/docs/actions";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EntityForm } from "@/features/docs/components/entity-form";
import { TagsForm } from "@/features/docs/components/tags-form";
import { getTags } from "@/features/docs/service/metadata";
import { getChapter, listBooks } from "@/features/docs/service/tree";
import { bookUrl, chapterUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Edit chapter" };

export default async function EditChapterPage({ params }: PageProps<"/books/[book]/chapter/[chapter]/edit">) {
  const actor = await requireActor();
  const { book: bookSlug, chapter: slug } = await params;
  const data = await getChapter(actor, bookSlug, slug);
  if (!data || !(await can(actor, "update", { type: "CHAPTER", id: data.chapter.id }))) notFound();
  const { book, chapter } = data;
  const tags = await getTags("CHAPTER", chapter.id);
  const targets = [];
  for (const b of await listBooks(actor)) {
    if (b.id !== book.id && (await can(actor, "create", { type: "BOOK", id: b.id })))
      targets.push({ id: b.id, name: b.name });
  }
  async function save(v: { name: string; description?: string }) {
    "use server";
    return updateChapterAction({ id: chapter.id, name: v.name, description: v.description });
  }
  async function move(v: { parentId?: string }) {
    "use server";
    if (!v.parentId) return { ok: false as const, error: "Choose a book." };
    return moveChapterAction({ id: chapter.id, toBookId: v.parentId });
  }
  return (
    <main className="grid max-w-3xl gap-8 py-6">
      <Breadcrumbs
        items={[
          { label: book.name, href: bookUrl(book.slug) },
          { label: chapter.name, href: chapterUrl(book.slug, chapter.slug) },
          { label: "Edit" },
        ]}
      />
      <section className="grid gap-4">
        <h1 className="text-xl font-semibold">Edit chapter</h1>
        <EntityForm submit={save} withDescription initial={chapter} submitLabel="Save" />
      </section>
      <section className="grid gap-3">
        <h2 className="font-medium">Tags</h2>
        <TagsForm entity={{ type: "CHAPTER", id: chapter.id }} initial={tags} />
      </section>
      {targets.length > 0 && (
        <section className="grid gap-4">
          <h2 className="font-medium">Move to another book</h2>
          <EntityForm
            submit={(v) => move({ parentId: v.parentId })}
            hideName
            parents={{ label: "Book", emptyLabel: "Choose a book…", options: targets }}
            submitLabel="Move chapter"
          />
        </section>
      )}
    </main>
  );
}
