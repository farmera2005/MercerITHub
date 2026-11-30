import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setShelfBooksAction, updateShelfAction } from "@/features/docs/actions";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EntityForm } from "@/features/docs/components/entity-form";
import { ShelfBooksForm } from "@/features/docs/components/shelf-books-form";
import { TagsForm } from "@/features/docs/components/tags-form";
import { getTags } from "@/features/docs/service/metadata";
import { getShelf, listBooks } from "@/features/docs/service/tree";
import { shelfUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Edit shelf" };

export default async function EditShelfPage({ params }: PageProps<"/shelves/[shelf]/edit">) {
  const actor = await requireActor();
  if (!can(actor, "docs.manageShelves")) notFound();
  const data = await getShelf(actor, (await params).shelf);
  if (!data) notFound();
  const { shelf, books } = data;
  const [allBooks, tags] = await Promise.all([listBooks(actor), getTags("SHELF", shelf.id)]);
  async function submit(v: { name: string; description?: string }) {
    "use server";
    return updateShelfAction({ id: shelf.id, name: v.name, description: v.description });
  }
  async function saveBooks(bookIds: string[]) {
    "use server";
    return setShelfBooksAction({ shelfId: shelf.id, bookIds });
  }
  return (
    <main className="mx-auto grid max-w-3xl gap-6 p-6">
      <Breadcrumbs
        items={[
          { label: "Shelves", href: "/shelves" },
          { label: shelf.name, href: shelfUrl(shelf.slug) },
          { label: "Edit" },
        ]}
      />
      <h1 className="text-xl font-semibold">Edit shelf</h1>
      <EntityForm submit={submit} withDescription initial={shelf} submitLabel="Save" />
      <ShelfBooksForm
        save={saveBooks}
        selected={books.map((b) => b.id)}
        books={allBooks.map((b) => ({ id: b.id, name: b.name }))}
      />
      <section className="grid gap-3">
        <h2 className="font-medium">Tags</h2>
        <TagsForm entity={{ type: "SHELF", id: shelf.id }} initial={tags} />
      </section>
    </main>
  );
}
