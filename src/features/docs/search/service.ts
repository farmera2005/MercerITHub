import "server-only";
import type { z } from "zod";
import type { Actor } from "@/server/actor";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { bookUrl, chapterUrl, pageUrl } from "../urls";
import { hasCriteria, parseSearch, type ParsedSearch, type SearchInput, type SearchType } from "./parse";
import { buildSearchSql, snippetSegments, type SearchRow } from "./sql";

export const PAGE_SIZE = 20;
const EXCERPT_CHARS = 220;

export interface SearchResult {
  type: SearchType;
  id: string;
  title: string;
  url: string;
  /** Book › Chapter (for pages and chapters). */
  context: string[];
  /** Heading path of the matching block, e.g. "Install › Prerequisites". */
  section: string | null;
  snippet: Array<{ text: string; hit: boolean }>;
  isSensitive: boolean;
}

export interface SearchResponse {
  parsed: ParsedSearch;
  results: SearchResult[];
  total: number;
  page: number;
  pageSize: number;
  ms: number;
}

const excerpt = (text: string | null | undefined) => {
  if (!text) return [];
  const t = text.replace(/\s+/g, " ").trim();
  return [{ text: t.length > EXCERPT_CHARS ? `${t.slice(0, EXCERPT_CHARS).trimEnd()}…` : t, hit: false }];
};

/** Keyword search over docs, permission-filtered like the UI (PLAN.md §5.5). */
export async function searchDocs(
  actor: Actor,
  input: z.output<typeof SearchInput>,
  opts: { pageSize?: number } = {},
): Promise<SearchResponse> {
  const started = performance.now();
  const parsed = parseSearch(input);
  const pageSize = opts.pageSize ?? PAGE_SIZE;
  const page = input.page;
  const empty = (): SearchResponse => ({ parsed, results: [], total: 0, page, pageSize, ms: 0 });
  if (!hasCriteria(parsed)) return empty();

  const f = parsed.filters;
  const [books, shelves] = await Promise.all([
    f.bookSlugs.length
      ? db.book.findMany({ where: { slug: { in: f.bookSlugs }, deletedAt: null }, select: { id: true } })
      : [],
    f.shelfSlugs.length
      ? db.shelf.findMany({ where: { slug: { in: f.shelfSlugs }, deletedAt: null }, select: { id: true } })
      : [],
  ]);
  // A filter naming something that doesn't exist matches nothing (rather than being ignored).
  if ((f.bookSlugs.length && !books.length) || (f.shelfSlugs.length && !shelves.length)) return empty();

  const rows = await db.$queryRaw<SearchRow[]>(
    buildSearchSql({
      text: parsed.text,
      principalKeys: actor.principalKeys,
      types: f.types,
      bookIds: books.map((b) => b.id),
      shelfIds: shelves.map((s) => s.id),
      tags: f.tags,
      updatedAfter: f.updatedAfter,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
  );

  const ids = (t: SearchType) => rows.filter((r) => r.type === t).map((r) => r.id);
  const [pages, chapters, bookRows, firstBlocks] = await Promise.all([
    db.page.findMany({
      where: { id: { in: ids("page") } },
      select: {
        id: true,
        title: true,
        slug: true,
        isSensitive: true,
        book: { select: { name: true, slug: true } },
        chapter: { select: { name: true } },
      },
    }),
    db.chapter.findMany({
      where: { id: { in: ids("chapter") } },
      select: { id: true, name: true, slug: true, book: { select: { name: true, slug: true } } },
    }),
    db.book.findMany({ where: { id: { in: ids("book") } }, select: { id: true, name: true, slug: true } }),
    // Title-only and filter-only page hits show the start of the page instead of a snippet.
    db.pageBlock.findMany({
      where: {
        pageId: { in: rows.filter((r) => r.type === "page" && !r.snippet).map((r) => r.id) },
        kind: { not: "HEADING" },
        text: { not: "" },
      },
      orderBy: { position: "asc" },
      distinct: ["pageId"],
      select: { pageId: true, text: true },
    }),
  ]);
  const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));
  const P = byId(pages);
  const C = byId(chapters);
  const B = byId(bookRows);
  const first = new Map(firstBlocks.map((b) => [b.pageId, b.text]));

  const results: SearchResult[] = [];
  for (const r of rows) {
    const snippet = r.snippet ? snippetSegments(r.snippet) : [];
    if (r.type === "page") {
      const p = P.get(r.id);
      if (!p) continue;
      results.push({
        type: "page",
        id: p.id,
        title: p.title,
        url: pageUrl(p.book.slug, p.slug, r.anchor ?? undefined),
        context: [p.book.name, ...(p.chapter ? [p.chapter.name] : [])],
        section: r.heading_path || null,
        snippet: snippet.length ? snippet : excerpt(first.get(p.id)),
        isSensitive: p.isSensitive,
      });
    } else if (r.type === "chapter") {
      const c = C.get(r.id);
      if (!c) continue;
      results.push({
        type: "chapter",
        id: c.id,
        title: c.name,
        url: chapterUrl(c.book.slug, c.slug),
        context: [c.book.name],
        section: null,
        snippet,
        isSensitive: false,
      });
    } else {
      const b = B.get(r.id);
      if (!b) continue;
      results.push({
        type: "book",
        id: b.id,
        title: b.name,
        url: bookUrl(b.slug),
        context: [],
        section: null,
        snippet,
        isSensitive: false,
      });
    }
  }
  const ms = Math.round(performance.now() - started);
  // Never log the query text: it can contain anything people type.
  logger.debug({ ms, results: results.length, total: rows[0]?.total ?? 0 }, "docs search");
  return { parsed, results, total: rows[0]?.total ?? 0, page, pageSize, ms };
}
