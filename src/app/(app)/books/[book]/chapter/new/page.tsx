import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createChapterAction } from "@/features/docs/actions";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EntityForm } from "@/features/docs/components/entity-form";
import { getBook } from "@/features/docs/service/tree";
import { bookUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "New chapter" };

export default async function NewChapterPage({ params }: PageProps<"/books/[book]/chapter/new">) {
  const actor = await requireActor();
  const data = await getBook(actor, (await params).book);
  if (!data || !(await can(actor, "create", { type: "BOOK", id: data.book.id }))) notFound();
  const bookId = data.book.id;
  async function submit(v: { name: string; description?: string }) {
    "use server";
    return createChapterAction({ bookId, name: v.name, description: v.description });
  }
  return (
    <main className="grid max-w-3xl gap-4 py-6">
      <Breadcrumbs items={[{ label: data.book.name, href: bookUrl(data.book.slug) }, { label: "New chapter" }]} />
      <h1 className="text-xl font-semibold">New chapter</h1>
      <EntityForm submit={submit} withDescription submitLabel="Create chapter" />
    </main>
  );
}
