import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EMPTY_DOC, type PMDoc } from "@/features/docs/content/types";
import { savePageAction } from "@/features/docs/editor-actions";
import { PageEditor, type SaveButton } from "@/features/docs/editor/page-editor";
import { getDraft } from "@/features/docs/service/drafts";
import { getPageBySlug } from "@/features/docs/service/tree";
import { bookUrl, pageUrl } from "@/features/docs/urls";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Edit page" };

export default async function EditPage({ params }: PageProps<"/books/[book]/page/[page]/edit">) {
  const actor = await requireActor();
  const { book: bookSlug, page: slug } = await params;
  const data = await getPageBySlug(actor, bookSlug, slug);
  if (!data || !(await can(actor, "update", { type: "PAGE", id: data.page.id }))) notFound();
  const { book, page } = data;

  // Start from the open (pending) revision if there is one, else the live version.
  const baseId = page.pendingRevisionId ?? page.publishedRevisionId;
  const base = baseId ? await db.pageRevision.findUnique({ where: { id: baseId } }) : null;
  const draft = await getDraft(actor, page.id);
  const startFromDraft = !base && draft; // new page (e.g. from a template): open the draft directly
  const initialContent = (startFromDraft ? draft.contentJson : (base?.contentJson ?? EMPTY_DOC)) as unknown as PMDoc;
  const initialTitle = startFromDraft ? draft.title : (base?.title ?? page.title);
  const offerDraft = !startFromDraft && draft && (!base || draft.updatedAt > base.createdAt) ? draft : null;

  const direct = can(actor, "docs.publishDirectly");
  const saveButtons: SaveButton[] = direct
    ? [{ label: "Publish", submit: false, primary: true }]
    : page.publishedRevisionId
      ? [{ label: "Submit for review", submit: true, primary: true }]
      : [
          { label: "Submit for review", submit: true, primary: true },
          { label: "Save draft", submit: false },
        ];
  const pageId = page.id;

  async function save(args: {
    title: string;
    content: PMDoc;
    mode: "WYSIWYG" | "MARKDOWN";
    summary: string;
    submit: boolean;
  }) {
    "use server";
    return savePageAction({
      pageId,
      title: args.title,
      content: args.content,
      editorMode: args.mode,
      summary: args.summary || undefined,
      baseRevisionId: baseId,
      submit: args.submit,
    });
  }

  return (
    <main className="grid gap-3 py-6">
      <Breadcrumbs
        items={[
          { label: book.name, href: bookUrl(book.slug) },
          { label: page.title, href: pageUrl(book.slug, page.slug) },
          { label: "Edit" },
        ]}
      />
      {!direct && page.publishedRevisionId && (
        <p className="text-muted-foreground text-sm">
          Your changes go to a Knowledge Manager for review. The current version stays live until they approve.
        </p>
      )}
      <PageEditor
        pageId={page.id}
        initialTitle={initialTitle}
        initialContent={initialContent}
        initialMode={(startFromDraft ? draft.editorMode : base?.editorMode) ?? "WYSIWYG"}
        baseRevisionId={baseId}
        draft={
          offerDraft
            ? {
                title: offerDraft.title,
                content: offerDraft.contentJson as unknown as PMDoc,
                mode: offerDraft.editorMode,
                savedAt: offerDraft.updatedAt.toISOString(),
              }
            : null
        }
        saveButtons={saveButtons}
        save={save}
        cancelHref={pageUrl(book.slug, page.slug)}
      />
    </main>
  );
}
