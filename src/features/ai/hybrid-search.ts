import "server-only";
import type { z } from "zod";
import type { Actor } from "@/server/actor";
import { db } from "@/server/db";
import { pageUrl } from "@/features/docs/urls";
import type { SearchInput } from "@/features/docs/search/parse";
import { searchDocs, type SearchResponse, type SearchResult } from "@/features/docs/search/service";
import { fuse, retrieveChunks } from "./retrieval";
import { aiActive, loadAiSettings } from "./settings";

/**
 * The search page with AI on (PLAN.md §12.2): the keyword search as before, plus pages found by
 * meaning, merged with reciprocal rank fusion on the first page of results. Filters and the
 * permission filter apply to both. Without AI, or on later pages, it's the keyword search alone.
 */
export async function hybridSearchDocs(
  actor: Actor,
  input: z.output<typeof SearchInput>,
): Promise<SearchResponse & { semantic: boolean }> {
  const keyword = await searchDocs(actor, input);
  const { text, filters: f } = keyword.parsed;
  const pagesWanted = !f.types.length || f.types.includes("page");
  if (input.page !== 1 || !text.trim() || !pagesWanted || !aiActive(await loadAiSettings()))
    return { ...keyword, semantic: false };

  const [books, shelves] = await Promise.all([
    f.bookSlugs.length ? db.book.findMany({ where: { slug: { in: f.bookSlugs } }, select: { id: true } }) : [],
    f.shelfSlugs.length ? db.shelf.findMany({ where: { slug: { in: f.shelfSlugs } }, select: { id: true } }) : [],
  ]);
  const chunks = await retrieveChunks(actor, text, {
    limit: 30,
    feature: "EMBEDDING",
    filters: {
      bookIds: books.map((b) => b.id),
      shelfIds: shelves.map((s) => s.id),
      tags: f.tags,
      updatedAfter: f.updatedAfter ?? undefined,
    },
  });
  if (!chunks.some((c) => c.similarity !== null)) return { ...keyword, semantic: false };

  // One entry per page: its best chunk.
  const best = new Map<string, (typeof chunks)[number]>();
  for (const c of chunks) if (!best.has(c.pageId)) best.set(c.pageId, c);
  const key = (r: Pick<SearchResult, "type" | "id">) => `${r.type}:${r.id}`;
  const order = fuse([keyword.results.map(key), [...best.keys()].map((id) => `page:${id}`)]);
  const fromKeyword = new Map(keyword.results.map((r) => [key(r), r]));
  const results: SearchResult[] = [];
  for (const { id } of order) {
    const r = fromKeyword.get(id);
    if (r) results.push(r);
    else {
      const c = best.get(id.slice("page:".length))!;
      const excerpt = c.text.replace(/\s+/g, " ").trim();
      results.push({
        type: "page",
        id: c.pageId,
        title: c.pageTitle,
        url: pageUrl(c.bookSlug, c.pageSlug, c.anchor),
        context: [c.bookName, ...(c.chapterName ? [c.chapterName] : [])],
        section: c.headingPath || null,
        snippet: [{ text: excerpt.length > 220 ? `${excerpt.slice(0, 220).trimEnd()}…` : excerpt, hit: false }],
        isSensitive: false,
      });
    }
  }
  const added = results.length - keyword.results.length;
  return {
    ...keyword,
    results: results.slice(0, keyword.pageSize),
    total: keyword.total + added,
    semantic: true,
  };
}
