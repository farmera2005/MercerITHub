import "server-only";
import type { Actor } from "@/server/actor";
import { assertCanOn, visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { inlineIncludes, resolveIncludes } from "../content/includes";
import type { PMDoc } from "../content/types";

/**
 * What one viewer may export from a page, chapter or book, in reading order. The same
 * permission filter as the UI: pages they can't view (and unpublished pages) are left out, and
 * includes are resolved for them. Sensitive pages are included for permitted users (exports
 * are not AI); every export is audited by the caller.
 */

export interface ExportPage {
  id: string;
  title: string;
  slug: string;
  /** Published HTML with includes resolved for this viewer. */
  html: string;
  /** Published document with includes inlined for this viewer (for Markdown). */
  doc: PMDoc;
  publishedAt: Date | null;
  author: string | null;
  isSensitive: boolean;
}

export interface ExportSection {
  chapter: { id: string; name: string; slug: string; description: string | null } | null;
  pages: ExportPage[];
}

export interface ExportBundle {
  type: "PAGE" | "CHAPTER" | "BOOK";
  id: string;
  title: string;
  description: string | null;
  book: { id: string; name: string; slug: string };
  sections: ExportSection[];
  /** Pages left out because this viewer can't see them or they aren't published. */
  skipped: number;
}

export type ExportRef = { type: "PAGE" | "CHAPTER" | "BOOK"; id: string };

async function loadPages(actor: Actor, ids: string[]): Promise<ExportPage[]> {
  const rows = await db.page.findMany({
    where: { id: { in: ids }, deletedAt: null, publishedRevisionId: { not: null } },
    select: {
      id: true,
      title: true,
      slug: true,
      isSensitive: true,
      publishedAt: true,
      publishedRevision: { select: { html: true, contentJson: true, author: { select: { name: true } } } },
    },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: ExportPage[] = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r?.publishedRevision) continue;
    out.push({
      id: r.id,
      title: r.title,
      slug: r.slug,
      html: await resolveIncludes(actor, r.publishedRevision.html),
      doc: await inlineIncludes(actor, r.publishedRevision.contentJson as unknown as PMDoc),
      publishedAt: r.publishedAt,
      author: r.publishedRevision.author?.name ?? null,
      isSensitive: r.isSensitive,
    });
  }
  return out;
}

export async function collectExport(actor: Actor, ref: ExportRef): Promise<ExportBundle> {
  await assertCanOn(actor, "view", ref);
  const visible = await visibleIds(actor, "PAGE");
  const pageOrder = { orderBy: [{ sortOrder: "asc" as const }, { title: "asc" as const }] };

  if (ref.type === "PAGE") {
    const page = await db.page.findFirst({
      where: { id: ref.id, deletedAt: null },
      select: { title: true, book: { select: { id: true, name: true, slug: true } } },
    });
    if (!page) throw new NotFoundError();
    const pages = await loadPages(actor, [ref.id]);
    if (!pages.length) throw new NotFoundError("This page has no published content to export.");
    return {
      type: "PAGE",
      id: ref.id,
      title: page.title,
      description: null,
      book: page.book,
      sections: [{ chapter: null, pages }],
      skipped: 0,
    };
  }

  if (ref.type === "CHAPTER") {
    const chapter = await db.chapter.findFirst({
      where: { id: ref.id, deletedAt: null },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        book: { select: { id: true, name: true, slug: true } },
        pages: { where: { deletedAt: null }, select: { id: true }, ...pageOrder },
      },
    });
    if (!chapter) throw new NotFoundError();
    const allowed = chapter.pages.filter((p) => visible.has(p.id)).map((p) => p.id);
    const pages = await loadPages(actor, allowed);
    const { pages: _all, book, ...info } = chapter;
    return {
      type: "CHAPTER",
      id: chapter.id,
      title: chapter.name,
      description: chapter.description,
      book,
      sections: [{ chapter: info, pages }],
      skipped: chapter.pages.length - pages.length,
    };
  }

  const book = await db.book.findFirst({
    where: { id: ref.id, deletedAt: null },
    select: { id: true, name: true, slug: true, description: true },
  });
  if (!book) throw new NotFoundError();
  const [chapterIds, chapters, pages] = await Promise.all([
    visibleIds(actor, "CHAPTER"),
    db.chapter.findMany({
      where: { bookId: book.id, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, slug: true, description: true, sortOrder: true },
    }),
    db.page.findMany({
      where: { bookId: book.id, deletedAt: null },
      select: { id: true, chapterId: true, sortOrder: true },
      ...pageOrder,
    }),
  ]);
  // Same order as the book page: top-level pages and chapters interleaved by sort order.
  const top = [
    ...pages.filter((p) => !p.chapterId).map((p) => ({ kind: "page" as const, id: p.id, sortOrder: p.sortOrder })),
    ...chapters.map((c) => ({ kind: "chapter" as const, id: c.id, sortOrder: c.sortOrder })),
  ].sort((a, b) => a.sortOrder - b.sortOrder);
  const sections: ExportSection[] = [];
  let total = 0;
  let loose: string[] = [];
  const flushLoose = async () => {
    if (loose.length) sections.push({ chapter: null, pages: await loadPages(actor, loose) });
    loose = [];
  };
  for (const item of top) {
    if (item.kind === "page") {
      total++;
      if (visible.has(item.id)) loose.push(item.id);
      continue;
    }
    await flushLoose();
    const c = chapters.find((x) => x.id === item.id)!;
    const inChapter = pages.filter((p) => p.chapterId === c.id);
    total += inChapter.length;
    if (!chapterIds.has(c.id)) continue;
    const { sortOrder: _s, ...info } = c;
    sections.push({
      chapter: info,
      pages: await loadPages(
        actor,
        inChapter.filter((p) => visible.has(p.id)).map((p) => p.id),
      ),
    });
  }
  await flushLoose();
  const exported = sections.reduce((n, s) => n + s.pages.length, 0);
  return {
    type: "BOOK",
    id: book.id,
    title: book.name,
    description: book.description,
    book: { id: book.id, name: book.name, slug: book.slug },
    sections,
    skipped: total - exported,
  };
}
