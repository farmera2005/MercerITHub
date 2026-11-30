"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { db } from "@/server/db";
import { discardDraft, heartbeatEditing, saveDraft, SaveDraftInput, stopEditing } from "./service/drafts";
import { searchPagesForPicker } from "./service/picker";
import { savePage, SavePageInput } from "./service/revisions";
import { saveTemplate, UpdateTemplateInput } from "./service/templates";
import { pageUrl } from "./urls";

export const savePageAction = serverAction(SavePageInput, async (actor, input) => {
  const result = await savePage(actor, input);
  const page = await db.page.findUniqueOrThrow({
    where: { id: input.pageId },
    select: { slug: true, book: { select: { slug: true } } },
  });
  revalidatePath("/", "layout");
  return { ...result, url: pageUrl(page.book.slug, page.slug) };
});

export const saveDraftAction = serverAction(SaveDraftInput, (actor, input) => saveDraft(actor, input));

export const discardDraftAction = serverAction(z.object({ pageId: z.uuid() }), (actor, { pageId }) =>
  discardDraft(actor, pageId),
);

export const heartbeatAction = serverAction(
  z.object({ pageId: z.uuid(), leaving: z.boolean().default(false) }),
  async (actor, { pageId, leaving }) => {
    if (leaving) {
      await stopEditing(actor, pageId);
      return [];
    }
    return heartbeatEditing(actor, pageId);
  },
);

export const pagePickerAction = serverAction(z.object({ q: z.string().max(100) }), (actor, { q }) =>
  searchPagesForPicker(actor, q),
);

export const saveTemplateAction = serverAction(
  UpdateTemplateInput,
  async (actor, input) => {
    const t = await saveTemplate(actor, input);
    revalidatePath("/templates");
    return { id: t.id, url: "/templates" };
  },
  { permission: "docs.manageTemplates" },
);
