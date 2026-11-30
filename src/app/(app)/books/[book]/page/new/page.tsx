import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createPageAction } from "@/features/docs/actions";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EntityForm } from "@/features/docs/components/entity-form";
import { listTemplates } from "@/features/docs/service/templates";
import { getBook } from "@/features/docs/service/tree";
import { bookUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "New page" };

export default async function NewPagePage({ params, searchParams }: PageProps<"/books/[book]/page/new">) {
  const actor = await requireActor();
  const data = await getBook(actor, (await params).book);
  if (!data) notFound();
  const { chapter } = await searchParams;
  const bookId = data.book.id;
  const chapters = [];
  for (const n of data.tree) {
    if (n.type === "CHAPTER" && (await can(actor, "create", { type: "CHAPTER", id: n.id })))
      chapters.push({ id: n.id, name: n.name });
  }
  if (!(await can(actor, "create", { type: "BOOK", id: bookId })) && chapters.length === 0) notFound();
  const templates = (await listTemplates()).map((t) => ({ id: t.id, name: t.name }));
  async function submit(v: { name: string; parentId?: string; templateId?: string }) {
    "use server";
    return createPageAction({ bookId, chapterId: v.parentId ?? null, title: v.name, templateId: v.templateId });
  }
  return (
    <main className="grid max-w-3xl gap-4 py-6">
      <Breadcrumbs items={[{ label: data.book.name, href: bookUrl(data.book.slug) }, { label: "New page" }]} />
      <h1 className="text-xl font-semibold">New page</h1>
      <EntityForm
        submit={submit}
        nameLabel="Title"
        parents={{ label: "Chapter", emptyLabel: "No chapter (top of the book)", options: chapters }}
        initial={{ parentId: typeof chapter === "string" ? chapter : undefined }}
        templates={{ options: templates, defaultId: data.book.defaultTemplateId }}
        submitLabel="Create page"
      />
    </main>
  );
}
