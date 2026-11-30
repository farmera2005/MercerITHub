"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { DeleteAttachmentInput, FeedbackInput, PageMetaInput, SetTagsInput, TagInput } from "./schemas";
import { deleteAttachment } from "./service/attachments";
import { ownerCandidates, savePageDetails, setTags, submitFeedback, tagSuggestions } from "./service/metadata";

const refresh = () => revalidatePath("/", "layout");

export const setTagsAction = serverAction(SetTagsInput, async (actor, input) => {
  await setTags(actor, input);
  refresh();
});

export const tagSuggestionsAction = serverAction(
  z.object({ q: z.string().max(60), name: z.string().max(60).optional() }),
  async (actor, input) => tagSuggestions(actor, input.q, input.name),
);

export const savePageDetailsAction = serverAction(
  PageMetaInput.extend({ tags: z.array(TagInput).max(50) }),
  async (actor, input) => {
    await savePageDetails(actor, input);
    refresh();
  },
);

export const ownerCandidatesAction = serverAction(
  z.object({ pageId: z.uuid(), q: z.string().max(100) }),
  async (actor, input) => ownerCandidates(actor, input.pageId, input.q),
);

export const submitFeedbackAction = serverAction(FeedbackInput, async (actor, input) => {
  await submitFeedback(actor, input);
});

export const deleteAttachmentAction = serverAction(DeleteAttachmentInput, async (actor, input) => {
  await deleteAttachment(actor, input.id);
  refresh();
});
