import "server-only";
import { db, type Tx } from "@/server/db";
import { logger } from "@/server/logger";
import { afterCommit } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { getSetting } from "@/server/settings";
import { chunkPage, embeddingText } from "./chunker";
import { AiUnavailableError, embed, toVector } from "./provider";
import { aiActive, loadAiSettings } from "./settings";

/**
 * The AI index of the docs (PLAN.md §12.2): chunks of published, non-Sensitive pages and their
 * embeddings. Chunks are derived data, like `page_blocks`: written directly, not audited (the
 * change that caused them is). Sensitive marking and deletion remove them in their own
 * transaction (removePageChunks); content changes queue a re-index (queueIndexPage); a nightly
 * re-index catches renames and moves. Retrieval filters Sensitive, deleted and unpublished pages
 * again, whatever is in the index.
 */

/** Removes a page's chunks (and, by cascade, their embeddings), inside the caller's transaction. */
export async function removePageChunks(tx: Tx, pageIds: string[]): Promise<void> {
  if (pageIds.length) await tx.docChunk.deleteMany({ where: { pageId: { in: pageIds } } });
}

/**
 * Queues a page's re-index once the caller's mutation commits. Debounced: one job per page waits
 * 60 s, so a burst of edits is indexed once, from the latest revision.
 */
export function queueIndexPage(pageIds: string | string[], delayMs = 60_000): void {
  const ids = Array.isArray(pageIds) ? pageIds : [pageIds];
  if (!ids.length) return;
  afterCommit(async () => {
    if (!(await getSetting("ai.enabled"))) return; // the backfill catches up when AI is turned on
    for (const pageId of ids)
      await enqueue(
        "ai",
        "indexPage",
        { pageId },
        { jobId: `index-${pageId}`, delay: delayMs, removeOnComplete: true, removeOnFail: true },
      );
  });
}

export interface IndexResult {
  chunks: number;
  rewritten: number;
  removed: number;
}

/** Rebuilds one page's chunks from its live search blocks; unchanged chunks keep their embeddings. */
export async function indexPage(pageId: string): Promise<IndexResult> {
  const page = await db.page.findUnique({
    where: { id: pageId },
    select: {
      id: true,
      title: true,
      isSensitive: true,
      deletedAt: true,
      publishedRevisionId: true,
      book: {
        select: {
          name: true,
          deletedAt: true,
          shelves: { where: { shelf: { deletedAt: null } }, select: { shelf: { select: { name: true } } } },
        },
      },
      chapter: { select: { name: true, deletedAt: true } },
      taggings: { select: { tag: { select: { name: true, value: true } } } },
      blocks: { orderBy: { position: "asc" }, select: { anchor: true, kind: true, headingPath: true, text: true } },
    },
  });
  const indexable =
    page &&
    !page.isSensitive &&
    !page.deletedAt &&
    page.publishedRevisionId &&
    !page.book.deletedAt &&
    !page.chapter?.deletedAt;
  if (!indexable) {
    const { count } = await db.docChunk.deleteMany({ where: { pageId } });
    return { chunks: 0, rewritten: 0, removed: count };
  }
  const chunks = chunkPage(page.blocks, {
    pageTitle: page.title,
    bookName: page.book.name,
    chapterName: page.chapter?.name ?? null,
    shelfNames: page.book.shelves.map((s) => s.shelf.name).sort(),
    tags: page.taggings.map((t) => (t.tag.value ? `${t.tag.name}: ${t.tag.value}` : t.tag.name)).sort(),
  });

  return db.$transaction(async (tx) => {
    // Hold the page row so a concurrent Sensitive mark waits for us, or we see it.
    const [row] = await tx.$queryRaw<Array<{ is_sensitive: boolean; deleted_at: Date | null }>>`
      SELECT is_sensitive, deleted_at FROM pages WHERE id = ${pageId}::uuid FOR SHARE`;
    if (!row || row.is_sensitive || row.deleted_at) {
      const { count } = await tx.docChunk.deleteMany({ where: { pageId } });
      return { chunks: 0, rewritten: 0, removed: count };
    }
    const existing = await tx.docChunk.findMany({
      where: { pageId },
      select: { id: true, position: true, contentHash: true },
    });
    const byPos = new Map(existing.map((c) => [c.position, c]));
    const { count: removed } = await tx.docChunk.deleteMany({ where: { pageId, position: { gte: chunks.length } } });
    let rewritten = 0;
    for (const c of chunks) {
      const old = byPos.get(c.position);
      const place = {
        anchor: c.anchor,
        anchors: c.anchors,
        headingPath: c.headingPath,
        revisionId: page.publishedRevisionId!,
      };
      if (old && old.contentHash === c.contentHash) {
        await tx.docChunk.update({ where: { id: old.id }, data: place });
        continue;
      }
      rewritten++;
      const content = {
        ...place,
        contextPrefix: c.contextPrefix,
        text: c.text,
        tokenCount: c.tokenCount,
        contentHash: c.contentHash,
        embeddingModel: null,
        embeddedAt: null,
      };
      if (old) {
        await tx.docChunk.update({ where: { id: old.id }, data: content });
        // The old embedding describes the old text: drop it until the new one is in.
        await tx.$executeRaw`DELETE FROM vec.doc_chunk_embeddings WHERE chunk_id = ${old.id}::uuid`;
      } else await tx.docChunk.create({ data: { pageId, position: c.position, ...content } });
    }
    return { chunks: chunks.length, rewritten, removed };
  });
}

/**
 * Embeds chunks that have no embedding (or one from another model), a batch at a time, while AI is
 * on. Returns how many were embedded.
 */
export async function embedPendingChunks(max = 2000): Promise<number> {
  const s = await loadAiSettings();
  if (!aiActive(s)) return 0;
  const model = s.models.embedding;
  let done = 0;
  while (done < max) {
    const batch = await db.docChunk.findMany({
      where: {
        OR: [{ embeddedAt: null }, { embeddingModel: { not: model } }],
        page: { isSensitive: false, deletedAt: null, publishedRevisionId: { not: null } },
      },
      orderBy: { createdAt: "asc" },
      take: 64,
      select: { id: true, pageId: true, contextPrefix: true, text: true, contentHash: true },
    });
    if (!batch.length) break;
    let vectors: number[][];
    try {
      ({ vectors } = await embed(
        { feature: "EMBEDDING", sourceRefs: { pages: [...new Set(batch.map((c) => c.pageId))] } },
        batch.map(embeddingText),
        "document",
      ));
    } catch (err) {
      if (err instanceof AiUnavailableError) return done;
      throw err;
    }
    await db.$transaction(async (tx) => {
      for (const [i, c] of batch.entries()) {
        // Only if the chunk is still what was embedded, and its page still may be indexed.
        const { count } = await tx.docChunk.updateMany({
          where: { id: c.id, contentHash: c.contentHash, page: { isSensitive: false, deletedAt: null } },
          data: { embeddedAt: new Date(), embeddingModel: model },
        });
        if (!count) continue;
        await tx.$executeRaw`
          INSERT INTO vec.doc_chunk_embeddings (chunk_id, model, embedding)
          VALUES (${c.id}::uuid, ${model}, ${toVector(vectors[i]!)}::vector)
          ON CONFLICT (chunk_id) DO UPDATE SET model = EXCLUDED.model, embedding = EXCLUDED.embedding`;
      }
    });
    done += batch.length;
  }
  return done;
}

export const INDEX_STATE = "ai.index.last";

/**
 * Re-indexes every published page (when AI is turned on, nightly, or after the embedding model
 * changes), then embeds what changed. Unchanged chunks cost nothing.
 */
export async function reindexAll(): Promise<{ pages: number; rewritten: number; embedded: number }> {
  const s = await loadAiSettings();
  if (!aiActive(s)) return { pages: 0, rewritten: 0, embedded: 0 };
  const pages = await db.page.findMany({
    where: { publishedRevisionId: { not: null }, deletedAt: null },
    select: { id: true },
  });
  // Chunks of pages that are no longer published or were deleted or marked Sensitive go too.
  await db.docChunk.deleteMany({
    where: { page: { OR: [{ isSensitive: true }, { deletedAt: { not: null } }, { publishedRevisionId: null }] } },
  });
  let rewritten = 0;
  for (const p of pages) rewritten += (await indexPage(p.id)).rewritten;
  const embedded = await embedPendingChunks(Number.MAX_SAFE_INTEGER);
  const result = { pages: pages.length, rewritten, embedded };
  await db.systemState.upsert({
    where: { key: INDEX_STATE },
    create: { key: INDEX_STATE, value: { at: new Date().toISOString(), ...result } },
    update: { value: { at: new Date().toISOString(), ...result } },
  });
  logger.info(result, "AI index rebuilt");
  return result;
}

/** For Admin → AI: how much of the docs is indexed. */
export async function indexStatus() {
  const [chunks, embedded, pages, last] = await Promise.all([
    db.docChunk.count(),
    db.docChunk.count({ where: { embeddedAt: { not: null } } }),
    db.docChunk.findMany({ distinct: ["pageId"], select: { pageId: true } }).then((r) => r.length),
    db.systemState.findUnique({ where: { key: INDEX_STATE } }),
  ]);
  return {
    chunks,
    embedded,
    pages,
    last: (last?.value as { at?: string; pages?: number } | null) ?? null,
  };
}
