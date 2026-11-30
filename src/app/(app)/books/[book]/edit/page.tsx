import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { updateBookAction } from "@/features/docs/actions";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EntityForm } from "@/features/docs/components/entity-form";
import { TagsForm } from "@/features/docs/components/tags-form";
import { getTags } from "@/features/docs/service/metadata";
import { listTemplates } from "@/features/docs/service/templates";
import { getBook, listShelves } from "@/features/docs/service/tree";
import { bookUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Edit book" };

export default async function EditBookPage({ params }: PageProps<"/books/[book]/edit">) {
  const actor = await requireActor();
  const data = await getBook(actor, (await params).book);
  if (!data || !(await can(actor, "update", { type: "BOOK", id: data.book.id }))) notFound();
  const { book } = data;
  const manageShelves = can(actor, "docs.manageShelves");
  const shelves = manageShelves ? (await listShelves(actor)).map((s) => ({ id: s.id, name: s.name })) : undefined;
  const current = book.shelves.map((s) => s.shelfId);
  const templates = (await listTemplates()).map((t) => ({ id: t.id, name: t.name }));
  const tags = await getTags("BOOK", book.id);
  async function submit(v: { name: string; description?: string; shelfIds?: string[]; templateId?: string }) {
    "use server";
    return updateBookAction({
      id: book.id,
      name: v.name,
      description: v.description,
      shelfIds: manageShelves ? (v.shelfIds ?? []) : undefined,
      defaultTemplateId: v.templateId ?? null,
    });
  }
  return (
    <main className="grid max-w-3xl gap-4 py-6">
      <Breadcrumbs items={[{ label: book.name, href: bookUrl(book.slug) }, { label: "Edit" }]} />
      <h1 className="text-xl font-semibold">Edit book</h1>
      <EntityForm
        submit={submit}
        withDescription
        shelves={shelves}
        initial={{ ...book, shelfIds: current }}
        templates={{
          options: templates,
          defaultId: book.defaultTemplateId,
          label: "Default template for new pages",
          emptyLabel: "None (blank page)",
        }}
        submitLabel="Save"
      />
      <section className="mt-4 grid gap-3">
        <h2 className="font-medium">Tags</h2>
        <TagsForm entity={{ type: "BOOK", id: book.id }} initial={tags} />
      </section>
    </main>
  );
}
