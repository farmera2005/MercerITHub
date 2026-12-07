import "server-only";
import { queueIndexPage, removePageChunks } from "@/features/ai/indexing";
import type { z } from "zod";
import type { EntityType } from "@/generated/prisma/enums";
import { uniqueSlug } from "@/lib/slug";
import type { Actor } from "@/server/actor";
import { audit, changedFields } from "@/server/audit";
import { assertCan, assertCanOn, can } from "@/server/authz";
import { recomputeResolvedPermissions } from "@/server/authz/resolved-permissions";
import type { Tx } from "@/server/db";
import { BadRequestError, NotFoundError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { templateContent } from "./templates";
import type {
  CreateBookInput,
  CreateChapterInput,
  CreatePageInput,
  CreateShelfInput,
  DeleteEntityInput,
  MoveChapterInput,
  MovePageInput,
  RenamePageInput,
  ReorderBookInput,
  SetShelfBooksInput,
  UpdateBookInput,
  UpdateChapterInput,
  UpdateShelfInput,
} from "../schemas";

type In<T extends z.ZodType> = z.output<T>;

// ── slug helpers (soft-deleted rows still hold their slug, so include them)

/** Words used as route segments next to slugs; never hand them out as slugs. */
const RESERVED = ["new", "edit", "permissions", "sort", "history", "move", "chapter", "page", "revisions", "export"];
const taken = (rows: Array<{ slug: string }>) => new Set([...RESERVED, ...rows.map((r) => r.slug)]);

async function shelfSlug(tx: Tx, name: string, exceptId?: string) {
  const rows = await tx.shelf.findMany({ where: { NOT: { id: exceptId } }, select: { slug: true } });
  return uniqueSlug(name, taken(rows));
}
async function bookSlug(tx: Tx, name: string, exceptId?: string) {
  const rows = await tx.book.findMany({ where: { NOT: { id: exceptId } }, select: { slug: true } });
  return uniqueSlug(name, taken(rows));
}
async function chapterSlug(tx: Tx, bookId: string, name: string, exceptId?: string) {
  const rows = await tx.chapter.findMany({ where: { bookId, NOT: { id: exceptId } }, select: { slug: true } });
  return uniqueSlug(name, taken(rows));
}
async function pageSlug(tx: Tx, bookId: string, title: string, exceptId?: string) {
  const rows = await tx.page.findMany({ where: { bookId, NOT: { id: exceptId } }, select: { slug: true } });
  return uniqueSlug(title, taken(rows));
}

/** Remembers an old URL (slug within its old scope) so it redirects to the entity's current URL. */
async function rememberSlug(tx: Tx, entityType: EntityType, scopeId: string | null, oldSlug: string, entityId: string) {
  await tx.slugRedirect.create({ data: { entityType, scopeId, oldSlug, entityId } });
}

/** Next sort position at the end of a book's top level (chapters + top-level pages share one order). */
async function nextBookPosition(tx: Tx, bookId: string) {
  const [c, p] = await Promise.all([
    tx.chapter.aggregate({ where: { bookId, deletedAt: null }, _max: { sortOrder: true } }),
    tx.page.aggregate({ where: { bookId, chapterId: null, deletedAt: null }, _max: { sortOrder: true } }),
  ]);
  return Math.max(c._max.sortOrder ?? -1, p._max.sortOrder ?? -1) + 1;
}
async function nextChapterPosition(tx: Tx, chapterId: string) {
  const r = await tx.page.aggregate({ where: { chapterId, deletedAt: null }, _max: { sortOrder: true } });
  return (r._max.sortOrder ?? -1) + 1;
}

// ── shelves

export async function createShelf(actor: Actor, input: In<typeof CreateShelfInput>) {
  assertCan(actor, "docs.manageShelves");
  return mutate(actor, async (tx) => {
    const max = await tx.shelf.aggregate({ _max: { sortOrder: true } });
    const shelf = await tx.shelf.create({
      data: {
        name: input.name,
        description: input.description,
        slug: await shelfSlug(tx, input.name),
        sortOrder: (max._max.sortOrder ?? -1) + 1,
        createdById: actor.userId,
        updatedById: actor.userId,
      },
    });
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: "shelf.create",
      entityType: "shelf",
      entityId: shelf.id,
      summary: shelf.name,
      after: shelf,
    });
    return shelf;
  });
}

export async function updateShelf(actor: Actor, input: In<typeof UpdateShelfInput>) {
  assertCan(actor, "docs.manageShelves");
  return mutate(actor, async (tx) => {
    const before = await tx.shelf.findFirst({ where: { id: input.id, deletedAt: null } });
    if (!before) throw new NotFoundError();
    const data: { name?: string; description?: string | null; slug?: string; updatedById: string } = {
      updatedById: actor.userId,
    };
    if (input.name !== undefined && input.name !== before.name) {
      data.name = input.name;
      data.slug = await shelfSlug(tx, input.name, before.id);
      await rememberSlug(tx, "SHELF", null, before.slug, before.id);
    }
    if (input.description !== undefined) data.description = input.description || null;
    const shelf = await tx.shelf.update({ where: { id: before.id }, data });
    await audit(tx, {
      action: "shelf.update",
      entityType: "shelf",
      entityId: shelf.id,
      summary: shelf.name,
      ...changedFields(before, shelf),
    });
    return shelf;
  });
}

/** Sets which books sit on a shelf, in order. Books the actor can't see are left untouched. */
export async function setShelfBooks(actor: Actor, input: In<typeof SetShelfBooksInput>) {
  assertCan(actor, "docs.manageShelves");
  return mutate(actor, async (tx) => {
    const shelf = await tx.shelf.findFirst({ where: { id: input.shelfId, deletedAt: null } });
    if (!shelf) throw new NotFoundError();
    for (const bookId of input.bookIds) await assertCanOn(actor, "view", { type: "BOOK", id: bookId }, tx);
    const current = await tx.shelfBook.findMany({ where: { shelfId: shelf.id } });
    const keepHidden: string[] = [];
    for (const sb of current) {
      if (!input.bookIds.includes(sb.bookId) && !(await can(actor, "view", { type: "BOOK", id: sb.bookId }, tx)))
        keepHidden.push(sb.bookId);
    }
    await tx.shelfBook.deleteMany({ where: { shelfId: shelf.id, bookId: { notIn: keepHidden } } });
    await tx.shelfBook.createMany({
      data: input.bookIds.map((bookId, i) => ({ shelfId: shelf.id, bookId, sortOrder: i })),
    });
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: "shelf.books.set",
      entityType: "shelf",
      entityId: shelf.id,
      summary: shelf.name,
      before: current.map((c) => c.bookId),
      after: input.bookIds,
    });
  });
}

// ── books

export async function createBook(actor: Actor, input: In<typeof CreateBookInput>) {
  return mutate(actor, async (tx) => {
    if (input.shelfIds.length === 0) assertCan(actor, "docs.manageShelves");
    for (const shelfId of input.shelfIds) await assertCanOn(actor, "create", { type: "SHELF", id: shelfId }, tx);
    const book = await tx.book.create({
      data: {
        name: input.name,
        description: input.description,
        slug: await bookSlug(tx, input.name),
        createdById: actor.userId,
        updatedById: actor.userId,
      },
    });
    for (const shelfId of input.shelfIds) {
      const max = await tx.shelfBook.aggregate({ where: { shelfId }, _max: { sortOrder: true } });
      await tx.shelfBook.create({ data: { shelfId, bookId: book.id, sortOrder: (max._max.sortOrder ?? -1) + 1 } });
    }
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: "book.create",
      entityType: "book",
      entityId: book.id,
      summary: book.name,
      after: { ...book, shelfIds: input.shelfIds },
    });
    return book;
  });
}

export async function updateBook(actor: Actor, input: In<typeof UpdateBookInput>) {
  return mutate(actor, async (tx) => {
    await assertCanOn(actor, "update", { type: "BOOK", id: input.id }, tx);
    const before = await tx.book.findFirst({ where: { id: input.id, deletedAt: null }, include: { shelves: true } });
    if (!before) throw new NotFoundError();
    const data: {
      name?: string;
      description?: string | null;
      slug?: string;
      defaultTemplateId?: string | null;
      updatedById: string;
    } = {
      updatedById: actor.userId,
    };
    if (input.defaultTemplateId !== undefined) data.defaultTemplateId = input.defaultTemplateId;
    if (input.name !== undefined && input.name !== before.name) {
      data.name = input.name;
      data.slug = await bookSlug(tx, input.name, before.id);
      await rememberSlug(tx, "BOOK", null, before.slug, before.id);
    }
    if (input.description !== undefined) data.description = input.description || null;
    const book = await tx.book.update({ where: { id: before.id }, data });
    if (input.shelfIds) {
      assertCan(actor, "docs.manageShelves");
      const old = before.shelves.map((s) => s.shelfId);
      const remove = old.filter((s) => !input.shelfIds!.includes(s));
      const add = input.shelfIds.filter((s) => !old.includes(s));
      if (remove.length) await tx.shelfBook.deleteMany({ where: { bookId: book.id, shelfId: { in: remove } } });
      for (const shelfId of add) {
        const max = await tx.shelfBook.aggregate({ where: { shelfId }, _max: { sortOrder: true } });
        await tx.shelfBook.create({ data: { shelfId, bookId: book.id, sortOrder: (max._max.sortOrder ?? -1) + 1 } });
      }
      if (remove.length || add.length) await recomputeResolvedPermissions(tx);
    }
    await audit(tx, {
      action: "book.update",
      entityType: "book",
      entityId: book.id,
      summary: book.name,
      before: {
        ...changedFields(before, book).before,
        ...(input.shelfIds ? { shelfIds: before.shelves.map((s) => s.shelfId) } : {}),
      },
      after: { ...changedFields(before, book).after, ...(input.shelfIds ? { shelfIds: input.shelfIds } : {}) },
    });
    return book;
  });
}

// ── chapters

export async function createChapter(actor: Actor, input: In<typeof CreateChapterInput>) {
  return mutate(actor, async (tx) => {
    await assertCanOn(actor, "create", { type: "BOOK", id: input.bookId }, tx);
    const chapter = await tx.chapter.create({
      data: {
        bookId: input.bookId,
        name: input.name,
        description: input.description,
        slug: await chapterSlug(tx, input.bookId, input.name),
        sortOrder: await nextBookPosition(tx, input.bookId),
        createdById: actor.userId,
        updatedById: actor.userId,
      },
    });
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: "chapter.create",
      entityType: "chapter",
      entityId: chapter.id,
      summary: chapter.name,
      after: chapter,
    });
    return chapter;
  });
}

export async function updateChapter(actor: Actor, input: In<typeof UpdateChapterInput>) {
  return mutate(actor, async (tx) => {
    await assertCanOn(actor, "update", { type: "CHAPTER", id: input.id }, tx);
    const before = await tx.chapter.findFirst({ where: { id: input.id, deletedAt: null } });
    if (!before) throw new NotFoundError();
    const data: { name?: string; description?: string | null; slug?: string; updatedById: string } = {
      updatedById: actor.userId,
    };
    if (input.name !== undefined && input.name !== before.name) {
      data.name = input.name;
      data.slug = await chapterSlug(tx, before.bookId, input.name, before.id);
      await rememberSlug(tx, "CHAPTER", before.bookId, before.slug, before.id);
    }
    if (input.description !== undefined) data.description = input.description || null;
    const chapter = await tx.chapter.update({ where: { id: before.id }, data });
    await audit(tx, {
      action: "chapter.update",
      entityType: "chapter",
      entityId: chapter.id,
      summary: chapter.name,
      ...changedFields(before, chapter),
    });
    return chapter;
  });
}

/** Moves a chapter (with its pages) to another book; slugs are re-made unique in the target. */
export async function moveChapter(actor: Actor, input: In<typeof MoveChapterInput>) {
  return mutate(actor, async (tx) => {
    await assertCanOn(actor, "update", { type: "CHAPTER", id: input.id }, tx);
    await assertCanOn(actor, "create", { type: "BOOK", id: input.toBookId }, tx);
    const chapter = await tx.chapter.findFirst({ where: { id: input.id, deletedAt: null } });
    if (!chapter) throw new NotFoundError();
    if (chapter.bookId === input.toBookId) return chapter;
    const newSlug = await chapterSlug(tx, input.toBookId, chapter.slug);
    const moved = await tx.chapter.update({
      where: { id: chapter.id },
      data: {
        bookId: input.toBookId,
        slug: newSlug,
        sortOrder: await nextBookPosition(tx, input.toBookId),
        updatedById: actor.userId,
      },
    });
    const pages = await tx.page.findMany({ where: { chapterId: chapter.id } });
    for (const p of pages) {
      const slug = await pageSlug(tx, input.toBookId, p.slug, p.id);
      await tx.page.update({ where: { id: p.id }, data: { bookId: input.toBookId, slug } });
      await rememberSlug(tx, "PAGE", chapter.bookId, p.slug, p.id);
    }
    await rememberSlug(tx, "CHAPTER", chapter.bookId, chapter.slug, chapter.id);
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: "chapter.move",
      entityType: "chapter",
      entityId: chapter.id,
      summary: chapter.name,
      before: { bookId: chapter.bookId },
      after: { bookId: input.toBookId, pages: pages.length },
    });
    return moved;
  });
}

// ── pages (structure only; content and revisions are in revisions.ts)

export async function createPage(actor: Actor, input: In<typeof CreatePageInput>) {
  return mutate(actor, (tx) => createPageTx(tx, actor, input));
}

/** createPage inside the caller's mutate(). */
export async function createPageTx(tx: Tx, actor: Actor, input: In<typeof CreatePageInput>) {
  const parent = input.chapterId
    ? ({ type: "CHAPTER", id: input.chapterId } as const)
    : ({ type: "BOOK", id: input.bookId } as const);
  await assertCanOn(actor, "create", parent, tx);
  if (input.chapterId) {
    const ch = await tx.chapter.findFirst({ where: { id: input.chapterId, bookId: input.bookId, deletedAt: null } });
    if (!ch) throw new BadRequestError("That chapter isn't in this book.");
  }
  const page = await tx.page.create({
    data: {
      bookId: input.bookId,
      chapterId: input.chapterId ?? null,
      title: input.title,
      slug: await pageSlug(tx, input.bookId, input.title),
      sortOrder: input.chapterId
        ? await nextChapterPosition(tx, input.chapterId)
        : await nextBookPosition(tx, input.bookId),
      status: "DRAFT",
      ownerId: actor.kind === "user" ? actor.userId : null,
      createdById: actor.userId,
      updatedById: actor.userId,
    },
  });
  const templateId =
    input.templateId ??
    (await tx.book.findUnique({ where: { id: input.bookId }, select: { defaultTemplateId: true } }))?.defaultTemplateId;
  if (templateId) {
    const { content } = await templateContent(templateId);
    await tx.pageDraft.create({
      data: { pageId: page.id, userId: actor.userId, title: page.title, contentJson: content as object },
    });
  }
  await recomputeResolvedPermissions(tx);
  await audit(tx, {
    action: "page.create",
    entityType: "page",
    entityId: page.id,
    summary: page.title,
    after: { ...page, templateId },
  });
  return page;
}

export async function renamePage(actor: Actor, input: In<typeof RenamePageInput>, client?: Tx) {
  const run = async (tx: Tx) => {
    await assertCanOn(actor, "update", { type: "PAGE", id: input.id }, tx);
    const before = await tx.page.findFirst({ where: { id: input.id, deletedAt: null } });
    if (!before) throw new NotFoundError();
    if (before.title === input.title) return before;
    const slug = await pageSlug(tx, before.bookId, input.title, before.id);
    await rememberSlug(tx, "PAGE", before.bookId, before.slug, before.id);
    const page = await tx.page.update({
      where: { id: before.id },
      data: { title: input.title, slug, updatedById: actor.userId },
    });
    await audit(tx, { action: "page.rename", entityType: "page", entityId: page.id, ...changedFields(before, page) });
    queueIndexPage(page.id); // the title is part of each chunk's place
    return page;
  };
  return client ? run(client) : mutate(actor, run);
}

export async function movePage(actor: Actor, input: In<typeof MovePageInput>) {
  return mutate(actor, async (tx) => {
    await assertCanOn(actor, "update", { type: "PAGE", id: input.id }, tx);
    const target = input.toChapterId
      ? ({ type: "CHAPTER", id: input.toChapterId } as const)
      : ({ type: "BOOK", id: input.toBookId } as const);
    await assertCanOn(actor, "create", target, tx);
    const page = await tx.page.findFirst({ where: { id: input.id, deletedAt: null } });
    if (!page) throw new NotFoundError();
    if (input.toChapterId) {
      const ch = await tx.chapter.findFirst({
        where: { id: input.toChapterId, bookId: input.toBookId, deletedAt: null },
      });
      if (!ch) throw new BadRequestError("That chapter isn't in the target book.");
    }
    const slug = page.bookId === input.toBookId ? page.slug : await pageSlug(tx, input.toBookId, page.slug, page.id);
    if (page.bookId !== input.toBookId) await rememberSlug(tx, "PAGE", page.bookId, page.slug, page.id);
    const moved = await tx.page.update({
      where: { id: page.id },
      data: {
        bookId: input.toBookId,
        chapterId: input.toChapterId ?? null,
        slug,
        sortOrder: input.toChapterId
          ? await nextChapterPosition(tx, input.toChapterId)
          : await nextBookPosition(tx, input.toBookId),
        updatedById: actor.userId,
      },
    });
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: "page.move",
      entityType: "page",
      entityId: page.id,
      summary: page.title,
      before: { bookId: page.bookId, chapterId: page.chapterId },
      after: { bookId: moved.bookId, chapterId: moved.chapterId },
    });
    queueIndexPage(moved.id);
    return moved;
  });
}

/**
 * Applies a book's complete new order (drag-and-drop): chapters and top-level pages share one
 * order; pages may move between chapters of the same book. Items the actor can't see keep
 * their place relative to each other at the end.
 */
export async function reorderBook(actor: Actor, input: In<typeof ReorderBookInput>) {
  return mutate(actor, async (tx) => {
    await assertCanOn(actor, "update", { type: "BOOK", id: input.bookId }, tx);
    const chapters = await tx.chapter.findMany({
      where: { bookId: input.bookId, deletedAt: null },
      select: { id: true },
    });
    const pages = await tx.page.findMany({
      where: { bookId: input.bookId, deletedAt: null },
      select: { id: true, chapterId: true },
    });
    const chapterIds = new Set(chapters.map((c) => c.id));
    const pageIds = new Set(pages.map((p) => p.id));
    let top = 0;
    const perChapter = new Map<string, number>();
    let moves = 0;
    for (const item of input.items) {
      if (item.type === "CHAPTER") {
        if (!chapterIds.has(item.id)) throw new BadRequestError("A chapter isn't in this book.");
        await tx.chapter.update({ where: { id: item.id }, data: { sortOrder: top++ } });
      } else {
        if (!pageIds.has(item.id)) throw new BadRequestError("A page isn't in this book.");
        if (item.chapterId && !chapterIds.has(item.chapterId))
          throw new BadRequestError("A chapter isn't in this book.");
        const sortOrder = item.chapterId ? (perChapter.get(item.chapterId) ?? 0) : top++;
        if (item.chapterId) perChapter.set(item.chapterId, sortOrder + 1);
        const before = pages.find((p) => p.id === item.id)!;
        if (before.chapterId !== item.chapterId) moves++;
        await tx.page.update({ where: { id: item.id }, data: { sortOrder, chapterId: item.chapterId } });
      }
    }
    if (moves) await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: "book.reorder",
      entityType: "book",
      entityId: input.bookId,
      after: { items: input.items.length, moves },
    });
  });
}

// ── delete (soft; recycle bin, restorable for 30 days)

export async function deleteEntity(actor: Actor, input: In<typeof DeleteEntityInput>) {
  return mutate(actor, async (tx) => {
    if (input.type === "SHELF") assertCan(actor, "docs.manageShelves");
    else await assertCanOn(actor, "delete", input, tx);
    const now = new Date();
    const stamp = { deletedAt: now, deletedById: actor.userId };
    let summary = "";
    if (input.type === "SHELF") {
      const s = await tx.shelf.update({ where: { id: input.id }, data: stamp });
      summary = s.name; // books stay; they may be on other shelves
    } else if (input.type === "BOOK") {
      const b = await tx.book.update({ where: { id: input.id }, data: stamp });
      await tx.chapter.updateMany({ where: { bookId: b.id, deletedAt: null }, data: stamp });
      await tx.page.updateMany({ where: { bookId: b.id, deletedAt: null }, data: stamp });
      await removePageChunks(
        tx,
        (await tx.page.findMany({ where: { bookId: b.id }, select: { id: true } })).map((p) => p.id),
      );
      summary = b.name;
    } else if (input.type === "CHAPTER") {
      const c = await tx.chapter.update({ where: { id: input.id }, data: stamp });
      await tx.page.updateMany({ where: { chapterId: c.id, deletedAt: null }, data: stamp });
      await removePageChunks(
        tx,
        (await tx.page.findMany({ where: { chapterId: c.id }, select: { id: true } })).map((p) => p.id),
      );
      summary = c.name;
    } else {
      const p = await tx.page.update({ where: { id: input.id }, data: stamp });
      await removePageChunks(tx, [p.id]);
      summary = p.title;
    }
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: `${input.type.toLowerCase()}.delete`,
      entityType: input.type.toLowerCase(),
      entityId: input.id,
      summary,
    });
  });
}
