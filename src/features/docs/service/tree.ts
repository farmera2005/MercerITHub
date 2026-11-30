import "server-only";
import type { EntityType } from "@/generated/prisma/enums";
import type { Actor } from "@/server/actor";
import { can, visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import type { TreeNode } from "./tree-types";

export type { TreeNode } from "./tree-types";

/** Read side of the docs structure. Everything is filtered by what the actor can view. */

export async function listShelves(actor: Actor) {
  const [shelfIds, bookIds] = await Promise.all([visibleIds(actor, "SHELF"), visibleIds(actor, "BOOK")]);
  const shelves = await db.shelf.findMany({
    where: { id: { in: [...shelfIds] }, deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: { books: { where: { book: { deletedAt: null } }, select: { bookId: true } } },
  });
  return shelves.map((s) => ({ ...s, bookCount: s.books.filter((b) => bookIds.has(b.bookId)).length }));
}

export async function getShelf(actor: Actor, slug: string) {
  const shelf = await db.shelf.findFirst({ where: { slug, deletedAt: null } });
  if (!shelf || !(await can(actor, "view", { type: "SHELF", id: shelf.id }))) return null;
  const bookIds = await visibleIds(actor, "BOOK");
  const links = await db.shelfBook.findMany({
    where: { shelfId: shelf.id, book: { deletedAt: null } },
    orderBy: { sortOrder: "asc" },
    include: { book: true },
  });
  return { shelf, books: links.filter((l) => bookIds.has(l.bookId)).map((l) => l.book) };
}

export async function listBooks(actor: Actor) {
  const ids = await visibleIds(actor, "BOOK");
  return db.book.findMany({ where: { id: { in: [...ids] }, deletedAt: null }, orderBy: { name: "asc" } });
}

/** A book's contents in display order (chapters and top-level pages interleaved). */
export async function getBookTree(actor: Actor, bookId: string): Promise<TreeNode[]> {
  const [chapterIds, pageIds] = await Promise.all([visibleIds(actor, "CHAPTER"), visibleIds(actor, "PAGE")]);
  const [chapters, pages] = await Promise.all([
    db.chapter.findMany({ where: { bookId, deletedAt: null }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    db.page.findMany({
      where: { bookId, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
      select: {
        id: true,
        slug: true,
        title: true,
        status: true,
        chapterId: true,
        sortOrder: true,
        isSensitive: true,
        pendingRevisionId: true,
      },
    }),
  ]);
  const visiblePages = pages.filter((p) => pageIds.has(p.id));
  const nodes: Array<TreeNode & { sortOrder: number }> = [];
  for (const c of chapters) {
    if (!chapterIds.has(c.id)) continue;
    nodes.push({
      type: "CHAPTER",
      id: c.id,
      slug: c.slug,
      name: c.name,
      sortOrder: c.sortOrder,
      pages: visiblePages
        .filter((p) => p.chapterId === c.id)
        .map(({ id, slug, title, status, isSensitive, pendingRevisionId }) => ({
          id,
          slug,
          title,
          status,
          isSensitive,
          editInReview: status === "PUBLISHED" && !!pendingRevisionId,
        })),
    });
  }
  for (const p of visiblePages.filter((x) => !x.chapterId)) {
    nodes.push({
      type: "PAGE",
      id: p.id,
      slug: p.slug,
      title: p.title,
      status: p.status,
      isSensitive: p.isSensitive,
      editInReview: p.status === "PUBLISHED" && !!p.pendingRevisionId,
      sortOrder: p.sortOrder,
    });
  }
  return nodes.sort((a, b) => a.sortOrder - b.sortOrder).map(({ sortOrder: _s, ...n }) => n as TreeNode);
}

export async function getBook(actor: Actor, slug: string) {
  const book = await db.book.findFirst({
    where: { slug, deletedAt: null },
    include: { shelves: { where: { shelf: { deletedAt: null } }, include: { shelf: true } } },
  });
  if (!book || !(await can(actor, "view", { type: "BOOK", id: book.id }))) return null;
  const shelfIds = await visibleIds(actor, "SHELF");
  return {
    book,
    shelves: book.shelves.filter((s) => shelfIds.has(s.shelfId)).map((s) => s.shelf),
    tree: await getBookTree(actor, book.id),
  };
}

export async function getChapter(actor: Actor, bookSlug: string, chapterSlug: string) {
  const book = await db.book.findFirst({ where: { slug: bookSlug, deletedAt: null } });
  if (!book) return null;
  const chapter = await db.chapter.findFirst({ where: { bookId: book.id, slug: chapterSlug, deletedAt: null } });
  if (!chapter || !(await can(actor, "view", { type: "CHAPTER", id: chapter.id }))) return null;
  const pageIds = await visibleIds(actor, "PAGE");
  const pages = await db.page.findMany({
    where: { chapterId: chapter.id, deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      updatedAt: true,
      pendingRevisionId: true,
      isSensitive: true,
    },
  });
  return { book, chapter, pages: pages.filter((p) => pageIds.has(p.id)) };
}

export async function getPageBySlug(actor: Actor, bookSlug: string, pageSlug: string) {
  const book = await db.book.findFirst({ where: { slug: bookSlug, deletedAt: null } });
  if (!book) return null;
  const page = await db.page.findFirst({
    where: { bookId: book.id, slug: pageSlug, deletedAt: null },
    include: {
      chapter: true,
      owner: { select: { id: true, name: true } },
      publishedRevision: { include: { author: { select: { name: true } } } },
    },
  });
  if (!page || !(await can(actor, "view", { type: "PAGE", id: page.id }))) return null;
  return { book, page };
}

/**
 * Finds where an old URL now points (renames and moves). Returns the current URL parts or
 * null. Only resolves to entities the actor can view.
 */
export async function resolveOldSlug(
  actor: Actor,
  type: EntityType,
  oldSlug: string,
  bookSlug?: string,
): Promise<{ bookSlug?: string; slug: string } | null> {
  let scopeId: string | null = null;
  if (bookSlug) {
    const scopeBook =
      (await db.book.findFirst({ where: { slug: bookSlug }, select: { id: true } })) ??
      (await db.slugRedirect
        .findFirst({ where: { entityType: "BOOK", oldSlug: bookSlug }, orderBy: { createdAt: "desc" } })
        .then((r) => (r ? { id: r.entityId } : null)));
    if (!scopeBook) return null;
    scopeId = scopeBook.id;
  }
  const r = await db.slugRedirect.findFirst({
    where: { entityType: type, oldSlug, ...(scopeId ? { scopeId } : {}) },
    orderBy: { createdAt: "desc" },
  });
  const entityId = r?.entityId;
  if (!entityId || !(await can(actor, "view", { type, id: entityId }))) return null;
  if (type === "SHELF") {
    const s = await db.shelf.findFirst({ where: { id: entityId, deletedAt: null } });
    return s ? { slug: s.slug } : null;
  }
  if (type === "BOOK") {
    const b = await db.book.findFirst({ where: { id: entityId, deletedAt: null } });
    return b ? { slug: b.slug } : null;
  }
  if (type === "CHAPTER") {
    const c = await db.chapter.findFirst({ where: { id: entityId, deletedAt: null }, include: { book: true } });
    return c ? { bookSlug: c.book.slug, slug: c.slug } : null;
  }
  const p = await db.page.findFirst({ where: { id: entityId, deletedAt: null }, include: { book: true } });
  return p ? { bookSlug: p.book.slug, slug: p.slug } : null;
}

/** Pages with a live version, most recently changed first (home page). */
export async function recentlyUpdated(actor: Actor, take = 10) {
  const ids = await visibleIds(actor, "PAGE");
  return db.page.findMany({
    where: { id: { in: [...ids] }, deletedAt: null, publishedRevisionId: { not: null } },
    orderBy: { publishedAt: "desc" },
    take,
    select: { id: true, title: true, slug: true, publishedAt: true, book: { select: { slug: true, name: true } } },
  });
}
