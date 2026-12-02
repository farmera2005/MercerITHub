import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { AiFeature } from "@/generated/prisma/enums";
import type { Actor } from "@/server/actor";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { embed, toVector } from "./provider";
import { aiActive, loadAiSettings } from "./settings";

/**
 * Hybrid retrieval over the AI index (PLAN.md §12.2): full text over chunks and vector similarity,
 * merged with reciprocal rank fusion. Both legs go through the same permission filter as the rest
 * of IT Hub (resolved_permissions on the actor's principal keys) and drop Sensitive, deleted and
 * unpublished pages, whatever the index holds.
 */

export interface ChunkFilters {
  bookIds?: string[];
  shelfIds?: string[];
  tags?: Array<{ name: string; value?: string }>;
  updatedAfter?: string; // YYYY-MM-DD
}

export interface RetrievedChunk {
  chunkId: string;
  pageId: string;
  pageTitle: string;
  pageSlug: string;
  bookSlug: string;
  bookName: string;
  chapterName: string | null;
  anchor: string;
  anchors: string[];
  headingPath: string;
  contextPrefix: string;
  text: string;
  score: number;
  /** Cosine similarity from the vector leg, when it found this chunk. */
  similarity: number | null;
}

const LEG_LIMIT = 50;
const RRF_K = 60;

/** WHERE conditions every retrieval shares: visible to the actor, live, not Sensitive, filters. */
function visible(actor: Actor, f: ChunkFilters): Prisma.Sql {
  const parts: Prisma.Sql[] = [
    Prisma.sql`p.deleted_at IS NULL AND p.is_sensitive = false AND p.published_revision_id IS NOT NULL`,
    Prisma.sql`b.deleted_at IS NULL`,
    Prisma.sql`EXISTS (SELECT 1 FROM resolved_permissions rp
      WHERE rp.entity_type = 'PAGE' AND rp.entity_id = p.id AND rp.can_view
        AND rp.principal_key = ANY(${actor.principalKeys}::text[]))`,
  ];
  if (f.bookIds?.length) parts.push(Prisma.sql`p.book_id = ANY(${f.bookIds}::uuid[])`);
  if (f.shelfIds?.length)
    parts.push(
      Prisma.sql`EXISTS (SELECT 1 FROM shelf_books sb WHERE sb.book_id = p.book_id AND sb.shelf_id = ANY(${f.shelfIds}::uuid[]))`,
    );
  for (const t of f.tags ?? [])
    parts.push(Prisma.sql`EXISTS (SELECT 1 FROM taggings tg JOIN tags tt ON tt.id = tg.tag_id
      WHERE tg.page_id = p.id AND lower(tt.name) = lower(${t.name})
        ${t.value !== undefined ? Prisma.sql`AND lower(tt.value) = lower(${t.value})` : Prisma.empty})`);
  if (f.updatedAfter) parts.push(Prisma.sql`p.updated_at >= ${f.updatedAfter}::date`);
  return Prisma.join(parts, " AND ");
}

async function keywordLeg(actor: Actor, query: string, f: ChunkFilters): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT c.id
    FROM doc_chunks c
    JOIN pages p ON p.id = c.page_id
    JOIN books b ON b.id = p.book_id,
    websearch_to_tsquery('english', search_text(${query})) q
    WHERE c.tsv @@ q AND ${visible(actor, f)}
    ORDER BY ts_rank_cd(c.tsv, q) DESC, c.id
    LIMIT ${LEG_LIMIT}`;
  return rows.map((r) => r.id);
}

async function vectorLeg(
  actor: Actor,
  vector: number[],
  model: string,
  f: ChunkFilters,
): Promise<Array<{ id: string; similarity: number }>> {
  return db.$transaction(async (tx) => {
    // pgvector's iterative scan keeps reading the index until enough rows pass the filters, so a
    // restricted user still gets a full list (PLAN §12.2).
    await tx.$executeRawUnsafe(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
    await tx.$executeRawUnsafe(`SET LOCAL hnsw.ef_search = 200`);
    const rows = await tx.$queryRaw<Array<{ id: string; distance: number }>>`
      WITH hits AS MATERIALIZED (
        SELECT c.id, e.embedding <=> ${toVector(vector)}::vector AS distance
        FROM vec.doc_chunk_embeddings e
        JOIN doc_chunks c ON c.id = e.chunk_id
        JOIN pages p ON p.id = c.page_id
        JOIN books b ON b.id = p.book_id
        WHERE e.model = ${model} AND ${visible(actor, f)}
        ORDER BY distance
        LIMIT ${LEG_LIMIT}
      )
      SELECT id, distance FROM hits ORDER BY distance`;
    return rows.map((r) => ({ id: r.id, similarity: 1 - Number(r.distance) }));
  });
}

/** Reciprocal rank fusion of ranked id lists. Pure. */
export function fuse(lists: string[][], k = RRF_K): Array<{ id: string; score: number }> {
  const score = new Map<string, number>();
  for (const list of lists) list.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1)));
  return [...score.entries()]
    .map(([id, s]) => ({ id, score: s }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}

export interface RetrieveOptions {
  limit?: number;
  filters?: ChunkFilters;
  /** Whose call the query embedding is logged under. */
  feature?: AiFeature;
  /** Skip the vector leg (AI off, or keyword-only). */
  keywordOnly?: boolean;
}

/** The best chunks for a question, best first. Without AI (or if Voyage fails), keyword only. */
export async function retrieveChunks(
  actor: Actor,
  query: string,
  opts: RetrieveOptions = {},
): Promise<RetrievedChunk[]> {
  const s = await loadAiSettings();
  let vec: { vector: number[]; model: string } | null = null;
  if (!opts.keywordOnly && aiActive(s) && query.trim()) {
    try {
      const { vectors, model } = await embed(
        { feature: opts.feature ?? "EMBEDDING", userId: actor.kind === "user" ? actor.userId : null },
        [query],
        "query",
      );
      vec = { vector: vectors[0]!, model };
    } catch (err) {
      logger.warn({ err: (err as Error).message }, "vector search unavailable; keyword only");
    }
  }
  return retrieveChunksWith(actor, query, vec, opts);
}

/** As retrieveChunks, with the query's embedding already made (or null for keyword only). */
export async function retrieveChunksWith(
  actor: Actor,
  query: string,
  vec: { vector: number[]; model: string } | null,
  opts: RetrieveOptions = {},
): Promise<RetrievedChunk[]> {
  const f = opts.filters ?? {};
  const limit = opts.limit ?? 10;
  const vectorPromise = vec ? vectorLeg(actor, vec.vector, vec.model, f) : Promise.resolve([]);
  const [keyword, vector] = await Promise.all([query.trim() ? keywordLeg(actor, query, f) : [], vectorPromise]);
  const fused = fuse([keyword, vector.map((v) => v.id)]).slice(0, limit);
  if (!fused.length) return [];
  const sim = new Map(vector.map((v) => [v.id, v.similarity]));
  const rows = await db.docChunk.findMany({
    where: { id: { in: fused.map((x) => x.id) } },
    select: {
      id: true,
      pageId: true,
      anchor: true,
      anchors: true,
      headingPath: true,
      contextPrefix: true,
      text: true,
      page: {
        select: {
          title: true,
          slug: true,
          book: { select: { slug: true, name: true } },
          chapter: { select: { name: true } },
        },
      },
    },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return fused.flatMap(({ id, score }) => {
    const r = byId.get(id);
    if (!r) return [];
    return [
      {
        chunkId: r.id,
        pageId: r.pageId,
        pageTitle: r.page.title,
        pageSlug: r.page.slug,
        bookSlug: r.page.book.slug,
        bookName: r.page.book.name,
        chapterName: r.page.chapter?.name ?? null,
        anchor: r.anchor,
        anchors: r.anchors,
        headingPath: r.headingPath,
        contextPrefix: r.contextPrefix,
        text: r.text,
        score,
        similarity: sim.get(id) ?? null,
      },
    ];
  });
}
