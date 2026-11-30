import { Prisma } from "@/generated/prisma/client";
import type { SearchFilters, SearchType } from "./parse";

/**
 * Builds the keyword-search query (PLAN.md §5.5). Pure: it only assembles SQL, so it's unit
 * tested; the service runs it.
 *
 * - Text goes through websearch_to_tsquery('english', …); matching uses the GIN indexes on
 *   page_blocks.tsv and pages.title_tsv. Books and chapters (a few hundred rows) are matched on
 *   name and description directly.
 * - Every candidate must have a resolved_permissions row with can_view for one of the actor's
 *   principal keys: the same filter as the UI. Sensitive pages are included (keyword search is
 *   allowed for permitted users; only AI is excluded).
 * - Pages: best block per page (ts_rank_cd), plus a boost for a title match. ts_headline runs
 *   only on the returned page of results.
 * - Without text (filters only), results are the most recently updated matches.
 */

export interface SearchSqlInput {
  text: string;
  principalKeys: string[];
  types: SearchType[];
  bookIds: string[];
  shelfIds: string[];
  tags: SearchFilters["tags"];
  updatedAfter?: string;
  limit: number;
  offset: number;
}

/** Highlight markers in snippets (control characters can't come from page text). */
export const HIT_START = "\u0001";
export const HIT_END = "\u0002";
/** "<" and ">" travel through ts_headline as these, or its parser would drop "<hostname>". */
const LT = "\u0003";
const GT = "\u0004";
const HEADLINE_OPTS = `StartSel=${HIT_START}, StopSel=${HIT_END}, MaxWords=35, MinWords=15, ShortWord=3, MaxFragments=2, FragmentDelimiter=" … "`;

const { sql, join, empty } = Prisma;

function canView(type: "PAGE" | "CHAPTER" | "BOOK", idColumn: Prisma.Sql, keys: string[]) {
  return sql`EXISTS (
    SELECT 1 FROM resolved_permissions rp
    WHERE rp.entity_type = ${type}::"EntityType" AND rp.entity_id = ${idColumn}
      AND rp.principal_key = ANY(${keys}::text[]) AND rp.can_view)`;
}

/** A tag on the item itself or (for pages and chapters) on an ancestor. */
function hasTag(tag: { name: string; value?: string }, owners: Prisma.Sql) {
  return sql`EXISTS (
    SELECT 1 FROM taggings tg JOIN tags t ON t.id = tg.tag_id
    WHERE lower(t.name) = lower(${tag.name})
      ${tag.value !== undefined ? sql`AND lower(t.value) = lower(${tag.value})` : empty}
      AND (${owners}))`;
}

/** name (A) + description (C), the same weights as page titles and bodies. */
const docVector = (name: Prisma.Sql, description: Prisma.Sql) =>
  sql`(setweight(to_tsvector('english', search_text(${name})), 'A') || setweight(to_tsvector('english', search_text(${description})), 'C'))`;

export function buildSearchSql(i: SearchSqlInput): Prisma.Sql {
  const hasText = i.text.trim().length > 0;
  const want = (t: SearchType) => i.types.length === 0 || i.types.includes(t);
  const after = i.updatedAfter ? sql`${i.updatedAfter}::date` : null;
  const parts: Prisma.Sql[] = [];
  const ctes: Prisma.Sql[] = [];

  if (want("page")) {
    const conds = [
      sql`p.deleted_at IS NULL`,
      sql`p.published_revision_id IS NOT NULL`,
      canView("PAGE", sql`p.id`, i.principalKeys),
    ];
    if (i.bookIds.length) conds.push(sql`p.book_id = ANY(${i.bookIds}::uuid[])`);
    if (i.shelfIds.length)
      conds.push(
        sql`EXISTS (SELECT 1 FROM shelf_books sb WHERE sb.book_id = p.book_id AND sb.shelf_id = ANY(${i.shelfIds}::uuid[]))`,
      );
    if (after) conds.push(sql`p.published_at >= ${after}`);
    for (const t of i.tags)
      conds.push(hasTag(t, sql`tg.page_id = p.id OR tg.chapter_id = p.chapter_id OR tg.book_id = p.book_id`));
    // Permitted, filtered pages; then ONE scan of the block GIN index joined to them (a
    // per-page lookup would repeat the index scan for every candidate).
    ctes.push(sql`cand AS MATERIALIZED (
      SELECT p.id, p.title_tsv, p.published_at FROM pages p WHERE ${join(conds, " AND ")})`);
    if (hasText) {
      ctes.push(sql`blk AS (
      SELECT DISTINCT ON (b.page_id) b.page_id, b.anchor, b.heading_path, b.text,
             ts_rank_cd(b.tsv, q.query) AS rank
      FROM page_blocks b CROSS JOIN q
      WHERE b.tsv @@ q.query AND b.page_id IN (SELECT id FROM cand)
      ORDER BY b.page_id, rank DESC, b.position)`);
    }
    parts.push(
      hasText
        ? sql`
      SELECT 'page'::text AS type, pg.id, blk.anchor, blk.heading_path, blk.text AS body,
             coalesce(blk.rank, 0)
               + CASE WHEN pg.title_tsv @@ q.query THEN 1.0 + ts_rank_cd(pg.title_tsv, q.query) ELSE 0 END AS score,
             pg.published_at AS updated_at
      FROM cand pg
      CROSS JOIN q
      LEFT JOIN blk ON blk.page_id = pg.id
      WHERE blk.page_id IS NOT NULL OR pg.title_tsv @@ q.query`
        : sql`
      SELECT 'page'::text AS type, pg.id, NULL::text AS anchor, NULL::text AS heading_path, NULL::text AS body,
             0::real AS score, pg.published_at AS updated_at
      FROM cand pg`,
    );
  }

  if (want("chapter")) {
    const conds = [sql`c.deleted_at IS NULL`, canView("CHAPTER", sql`c.id`, i.principalKeys)];
    if (i.bookIds.length) conds.push(sql`c.book_id = ANY(${i.bookIds}::uuid[])`);
    if (i.shelfIds.length)
      conds.push(
        sql`EXISTS (SELECT 1 FROM shelf_books sb WHERE sb.book_id = c.book_id AND sb.shelf_id = ANY(${i.shelfIds}::uuid[]))`,
      );
    if (after) conds.push(sql`c.updated_at >= ${after}`);
    for (const t of i.tags) conds.push(hasTag(t, sql`tg.chapter_id = c.id OR tg.book_id = c.book_id`));
    const vec = docVector(sql`c.name`, sql`c.description`);
    parts.push(sql`
      SELECT 'chapter'::text AS type, c.id, NULL::text AS anchor, NULL::text AS heading_path, c.description AS body,
             ${hasText ? sql`ts_rank_cd(${vec}, q.query) + 1.0` : sql`0::real`} AS score, c.updated_at
      FROM chapters c ${hasText ? sql`CROSS JOIN q` : empty}
      WHERE ${join(conds, " AND ")} ${hasText ? sql`AND ${vec} @@ q.query` : empty}`);
  }

  if (want("book")) {
    const conds = [sql`bk.deleted_at IS NULL`, canView("BOOK", sql`bk.id`, i.principalKeys)];
    if (i.bookIds.length) conds.push(sql`bk.id = ANY(${i.bookIds}::uuid[])`);
    if (i.shelfIds.length)
      conds.push(
        sql`EXISTS (SELECT 1 FROM shelf_books sb WHERE sb.book_id = bk.id AND sb.shelf_id = ANY(${i.shelfIds}::uuid[]))`,
      );
    if (after) conds.push(sql`bk.updated_at >= ${after}`);
    for (const t of i.tags) conds.push(hasTag(t, sql`tg.book_id = bk.id`));
    const vec = docVector(sql`bk.name`, sql`bk.description`);
    parts.push(sql`
      SELECT 'book'::text AS type, bk.id, NULL::text AS anchor, NULL::text AS heading_path, bk.description AS body,
             ${hasText ? sql`ts_rank_cd(${vec}, q.query) + 1.0` : sql`0::real`} AS score, bk.updated_at
      FROM books bk ${hasText ? sql`CROSS JOIN q` : empty}
      WHERE ${join(conds, " AND ")} ${hasText ? sql`AND ${vec} @@ q.query` : empty}`);
  }

  if (parts.length === 0) parts.push(sql`SELECT NULL::text AS type, NULL::uuid AS id WHERE false`);

  const headline = hasText
    ? sql`CASE WHEN r.body IS NULL THEN NULL
             ELSE ts_headline('english', translate(r.body, '<>', ${LT + GT}), q.query, ${HEADLINE_OPTS}) END`
    : sql`NULL::text`;

  return sql`
    WITH q AS (SELECT websearch_to_tsquery('english', search_text(${i.text})) AS query),
    ${ctes.length ? sql`${join(ctes, ",\n")},` : empty}
    hits AS (${join(parts, " UNION ALL ")}),
    ranked AS (
      SELECT h.*, count(*) OVER () AS total FROM hits h
      ORDER BY h.score DESC, h.updated_at DESC NULLS LAST, h.id
      LIMIT ${i.limit} OFFSET ${i.offset}
    )
    SELECT r.type, r.id, r.anchor, r.heading_path, r.score::float8 AS score, r.total::int AS total,
           ${headline} AS snippet
    FROM ranked r CROSS JOIN q
    ORDER BY r.score DESC, r.updated_at DESC NULLS LAST, r.id`;
}

export interface SearchRow {
  type: SearchType;
  id: string;
  anchor: string | null;
  heading_path: string | null;
  score: number;
  total: number;
  snippet: string | null;
}

/** Splits a ts_headline snippet into plain-text segments; `hit` marks highlighted words. */
export function snippetSegments(snippet: string): Array<{ text: string; hit: boolean }> {
  const out: Array<{ text: string; hit: boolean }> = [];
  const re = new RegExp(`${HIT_START}([^${HIT_END}]*)${HIT_END}`, "g");
  let last = 0;
  for (const m of snippet.matchAll(re)) {
    if (m.index > last) out.push({ text: snippet.slice(last, m.index), hit: false });
    out.push({ text: m[1] ?? "", hit: true });
    last = m.index + m[0].length;
  }
  if (last < snippet.length) out.push({ text: snippet.slice(last), hit: false });
  return out
    .map((s) => ({
      ...s,
      text: s.text
        .replaceAll(LT, "<")
        .replaceAll(GT, ">")
        // strip any other control characters
        .replace(/[\u0000-\u0008\u000b-\u001f]/g, ""),
    }))
    .filter((s) => s.text.length > 0);
}
