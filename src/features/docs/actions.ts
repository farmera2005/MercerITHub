"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import { db } from "@/server/db";
import { SetOverridesInput, setOverrides } from "./permissions";
import {
  CreateBookInput,
  CreateChapterInput,
  CreatePageInput,
  CreateShelfInput,
  DeleteEntityInput,
  MoveChapterInput,
  MovePageInput,
  RenamePageInput,
  ReorderBookInput,
  RestoreEntityInput,
  SetShelfBooksInput,
  ToggleFavoriteInput,
  UpdateBookInput,
  UpdateChapterInput,
  UpdateShelfInput,
} from "./schemas";
import { toggleFavorite } from "./service/personal";
import { restoreEntity } from "./service/recycle";
import {
  createBook,
  createChapter,
  createPage,
  createShelf,
  deleteEntity,
  moveChapter,
  movePage,
  renamePage,
  reorderBook,
  setShelfBooks,
  updateBook,
  updateChapter,
  updateShelf,
} from "./service/structure";
import { bookUrl, chapterUrl, pageUrl, shelfUrl } from "./urls";

const refresh = () => revalidatePath("/", "layout");

export const setOverridesAction = serverAction(SetOverridesInput, async (actor, input) => {
  await setOverrides(actor, input);
  refresh();
});

export const createShelfAction = serverAction(CreateShelfInput, async (actor, input) => {
  const s = await createShelf(actor, input);
  refresh();
  return { url: shelfUrl(s.slug) };
});

export const updateShelfAction = serverAction(UpdateShelfInput, async (actor, input) => {
  const s = await updateShelf(actor, input);
  refresh();
  return { url: shelfUrl(s.slug) };
});

export const setShelfBooksAction = serverAction(SetShelfBooksInput, async (actor, input) => {
  await setShelfBooks(actor, input);
  refresh();
});

export const createBookAction = serverAction(CreateBookInput, async (actor, input) => {
  const b = await createBook(actor, input);
  refresh();
  return { url: bookUrl(b.slug) };
});

export const updateBookAction = serverAction(UpdateBookInput, async (actor, input) => {
  const b = await updateBook(actor, input);
  refresh();
  return { url: bookUrl(b.slug) };
});

export const createChapterAction = serverAction(CreateChapterInput, async (actor, input) => {
  const c = await createChapter(actor, input);
  const book = await db.book.findUniqueOrThrow({ where: { id: c.bookId }, select: { slug: true } });
  refresh();
  return { url: chapterUrl(book.slug, c.slug) };
});

export const updateChapterAction = serverAction(UpdateChapterInput, async (actor, input) => {
  const c = await updateChapter(actor, input);
  const book = await db.book.findUniqueOrThrow({ where: { id: c.bookId }, select: { slug: true } });
  refresh();
  return { url: chapterUrl(book.slug, c.slug) };
});

export const moveChapterAction = serverAction(MoveChapterInput, async (actor, input) => {
  const c = await moveChapter(actor, input);
  const book = await db.book.findUniqueOrThrow({ where: { id: c.bookId }, select: { slug: true } });
  refresh();
  return { url: chapterUrl(book.slug, c.slug) };
});

export const createPageAction = serverAction(CreatePageInput, async (actor, input) => {
  const p = await createPage(actor, input);
  const book = await db.book.findUniqueOrThrow({ where: { id: p.bookId }, select: { slug: true } });
  refresh();
  return { url: pageUrl(book.slug, p.slug) }; // §7.6 switches this to the editor
});

export const renamePageAction = serverAction(RenamePageInput, async (actor, input) => {
  const p = await renamePage(actor, input);
  const book = await db.book.findUniqueOrThrow({ where: { id: p.bookId }, select: { slug: true } });
  refresh();
  return { url: pageUrl(book.slug, p.slug) };
});

export const movePageAction = serverAction(MovePageInput, async (actor, input) => {
  const p = await movePage(actor, input);
  const book = await db.book.findUniqueOrThrow({ where: { id: p.bookId }, select: { slug: true } });
  refresh();
  return { url: pageUrl(book.slug, p.slug) };
});

export const reorderBookAction = serverAction(ReorderBookInput, async (actor, input) => {
  await reorderBook(actor, input);
  refresh();
});

export const deleteEntityAction = serverAction(
  DeleteEntityInput.extend({ returnTo: z.string().startsWith("/").max(500) }),
  async (actor, { returnTo, ...ref }) => {
    await deleteEntity(actor, ref);
    refresh();
    return { url: returnTo };
  },
);

export const restoreEntityAction = serverAction(
  RestoreEntityInput,
  async (actor, input) => {
    await restoreEntity(actor, input);
    refresh();
  },
  { permission: "admin.recycleBin" },
);

export const toggleFavoriteAction = serverAction(ToggleFavoriteInput, async (actor, input) => {
  const on = await toggleFavorite(actor, input);
  refresh();
  return { favorite: on };
});
