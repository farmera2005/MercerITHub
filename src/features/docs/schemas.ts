import { z } from "zod";

/** Shared zod schemas for the docs module (server actions, API routes and OpenAPI). */

const name = z.string().trim().min(1, "Name is required.").max(120, "Keep names under 120 characters.");
const description = z.string().trim().max(2000).optional();
const id = z.uuid();

export const EntityTypeSchema = z.enum(["SHELF", "BOOK", "CHAPTER", "PAGE"]);
export const EntityRefSchema = z.object({ type: EntityTypeSchema, id });

export const CreateShelfInput = z.object({ name, description });
export const UpdateShelfInput = z.object({ id, name: name.optional(), description });
export const SetShelfBooksInput = z.object({ shelfId: id, bookIds: z.array(id).max(500) });

export const CreateBookInput = z.object({ name, description, shelfIds: z.array(id).max(20).default([]) });
export const UpdateBookInput = z.object({
  id,
  name: name.optional(),
  description,
  shelfIds: z.array(id).max(20).optional(),
  defaultTemplateId: id.nullish(),
});

export const CreateChapterInput = z.object({ bookId: id, name, description });
export const UpdateChapterInput = z.object({ id, name: name.optional(), description });
export const MoveChapterInput = z.object({ id, toBookId: id });

export const CreatePageInput = z.object({
  bookId: id,
  chapterId: id.nullish(),
  title: z.string().trim().min(1, "Title is required.").max(200),
  templateId: id.optional(),
});
export const RenamePageInput = z.object({ id, title: z.string().trim().min(1).max(200) });
export const MovePageInput = z.object({ id, toBookId: id, toChapterId: id.nullish() });

/** The complete desired order of one book: chapters and top-level pages interleaved, chapter pages after their chapter. */
export const ReorderBookInput = z.object({
  bookId: id,
  items: z.array(z.object({ type: z.enum(["CHAPTER", "PAGE"]), id, chapterId: id.nullable() })).max(5000),
});

export const DeleteEntityInput = EntityRefSchema;
export const RestoreEntityInput = EntityRefSchema;
export const ToggleFavoriteInput = EntityRefSchema;

// Page metadata (§7.8)
export const TagInput = z.object({
  name: z.string().trim().min(1, "Tag name is required.").max(60),
  value: z.string().trim().max(120).default(""),
});
export const SetTagsInput = z.object({ entity: EntityRefSchema, tags: z.array(TagInput).max(50) });
export const PageMetaInput = z.object({
  pageId: id,
  ownerId: id.nullable().optional(),
  reviewDueAt: z.coerce.date().nullable().optional(),
  isSensitive: z.boolean().optional(),
});
export const FeedbackInput = z.object({
  pageId: id,
  helpful: z.boolean(),
  comment: z.string().trim().max(2000).optional(),
});
export const DeleteAttachmentInput = z.object({ id });
