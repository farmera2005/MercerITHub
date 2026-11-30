import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EMPTY_DOC, type PMDoc } from "@/features/docs/content/types";
import { saveTemplateAction } from "@/features/docs/editor-actions";
import { PageEditor } from "@/features/docs/editor/page-editor";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Edit template" };

/** Template editor (Knowledge Managers): the page editor, saving to the template. `new` creates one. */
export default async function TemplateEditPage({ params }: PageProps<"/templates/[id]">) {
  const actor = await requireActor();
  if (!can(actor, "docs.manageTemplates")) notFound();
  const { id } = await params;
  const template = id === "new" ? null : await db.pageTemplate.findUnique({ where: { id } });
  if (id !== "new" && !template) notFound();
  const templateId = template?.id;
  async function save(args: { title: string; content: PMDoc }) {
    "use server";
    return saveTemplateAction({
      id: templateId,
      name: args.title,
      content: args.content,
      description: template?.description ?? undefined,
      isActive: true,
    });
  }
  return (
    <main className="mx-auto grid max-w-screen-xl gap-3 p-6">
      <Breadcrumbs
        items={[{ label: "Page templates", href: "/templates" }, { label: template?.name ?? "New template" }]}
      />
      <PageEditor
        initialTitle={template?.name ?? "New template"}
        titleLabel="Template name"
        initialContent={(template?.contentJson as unknown as PMDoc) ?? EMPTY_DOC}
        initialMode="WYSIWYG"
        baseRevisionId={null}
        saveButtons={[{ label: "Save template", submit: false, primary: true }]}
        save={save}
        cancelHref="/templates"
      />
    </main>
  );
}
