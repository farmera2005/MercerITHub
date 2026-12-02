/**
 * Hybrid retrieval benchmark (PLAN.md §12.3.4): keyword and vector search over the AI index of the
 * perf database (pnpm seed:perf), as an Agent and as a group-restricted Requester. Reports
 * p50/p95/max database time for retrieveChunks (both legs, the fusion and the hydration) and fails
 * if anyone gets a chunk of a page they can't view.
 *
 * Embeddings are the AI stand-in's word hashing, computed here (no provider, no network), so the
 * numbers are the database's share; a real query embedding adds the provider's round trip.
 *
 *   pnpm seed:perf && pnpm bench:hybrid
 */
import "dotenv/config";
import { principalKeysFor, type Actor } from "@/server/actor";
import { visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import { embeddingText } from "@/features/ai/chunker";
import { indexPage } from "@/features/ai/indexing";
import { toVector } from "@/features/ai/provider";
import { retrieveChunksWith } from "@/features/ai/retrieval";
import type { Role } from "@/generated/prisma/enums";
import { embedText } from "../docker/dev/ai/embed.mjs";
import { rng, SEARCH_TERMS } from "./lib/doc-gen";
import { PERF_GROUP, perfDatabaseUrl } from "./seed-perf-config";

const QUERIES = 100;
const WARMUP = 10;
const MODEL = "bench-hash";

function actor(name: string, roles: Role[], groupIds: string[] = []): Actor {
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: "00000000-0000-7000-8000-000000000001",
    displayName: name,
    roles: all,
    groupIds,
    principalKeys: principalKeysFor(all, groupIds),
  };
}

/** Questions as IT staff type them: a system, a symptom, a site. */
function questions(): string[] {
  const r = rng(7);
  const t = SEARCH_TERMS;
  return Array.from({ length: QUERIES }, (_, i) =>
    i % 3 === 0
      ? `how do I ${r.pick(t.words)} the ${r.pick(t.systems)}`
      : i % 3 === 1
        ? `${r.pick(t.systems)} ${r.pick(t.words)} at ${r.pick(t.sites)}`
        : r.pick(t.phrases),
  );
}

async function prepareIndex() {
  const pages = await db.page.findMany({
    where: { deletedAt: null, publishedRevisionId: { not: null }, isSensitive: false },
    select: { id: true },
  });
  const chunked = await db.docChunk.findMany({ distinct: ["pageId"], select: { pageId: true } });
  if (chunked.length < pages.length) {
    console.log(`Indexing ${pages.length} pages…`);
    for (const p of pages) await indexPage(p.id);
  }
  for (;;) {
    const batch = await db.docChunk.findMany({
      where: { OR: [{ embeddedAt: null }, { embeddingModel: { not: MODEL } }] },
      take: 500,
      select: { id: true, contextPrefix: true, text: true },
    });
    if (!batch.length) break;
    await db.$transaction(async (tx) => {
      for (const c of batch) {
        await tx.$executeRaw`
          INSERT INTO vec.doc_chunk_embeddings (chunk_id, model, embedding)
          VALUES (${c.id}::uuid, ${MODEL}, ${toVector(embedText(embeddingText(c)))}::vector)
          ON CONFLICT (chunk_id) DO UPDATE SET model = EXCLUDED.model, embedding = EXCLUDED.embedding`;
        await tx.docChunk.update({ where: { id: c.id }, data: { embeddedAt: new Date(), embeddingModel: MODEL } });
      }
    });
  }
  return { pages: pages.length, chunks: await db.docChunk.count() };
}

const pct = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;

async function run(who: Actor, list: string[]) {
  const allowed = await visibleIds(who, "PAGE");
  const times: number[] = [];
  let leaks = 0;
  let hits = 0;
  const search = (q: string) => retrieveChunksWith(who, q, { vector: embedText(q), model: MODEL }, { limit: 10 });
  for (let i = 0; i < WARMUP; i++) await search(list[i % list.length]!);
  for (const q of list) {
    const t0 = performance.now();
    const chunks = await search(q);
    times.push(performance.now() - t0);
    hits += chunks.length;
    leaks += chunks.filter((c) => !allowed.has(c.pageId)).length;
  }
  const sorted = [...times].sort((a, b) => a - b);
  return { p50: pct(sorted, 50), p95: pct(sorted, 95), max: sorted[sorted.length - 1]!, hits, leaks };
}

async function main() {
  process.env.DATABASE_URL = perfDatabaseUrl();
  const { pages, chunks } = await prepareIndex();
  if (pages < 2000) throw new Error(`The perf database has ${pages} published pages; run pnpm seed:perf first.`);
  const group = await db.group.findFirstOrThrow({ where: { name: PERF_GROUP } });
  const list = questions();
  const results = {
    agent: await run(actor("bench agent", ["AGENT"]), list),
    "group-restricted requester": await run(actor("bench requester", [], [group.id]), list),
  };
  const fmt = (n: number) => `${n.toFixed(1)} ms`.padStart(10);
  console.log(`\nHybrid retrieval: ${pages} pages, ${chunks} chunks, ${QUERIES} questions per actor\n`);
  console.log(`${"actor".padEnd(28)}${"p50".padStart(10)}${"p95".padStart(10)}${"max".padStart(10)}  chunks returned`);
  let failed = false;
  for (const [name, r] of Object.entries(results)) {
    console.log(`${name.padEnd(28)}${fmt(r.p50)}${fmt(r.p95)}${fmt(r.max)}  ${r.hits}`);
    if (r.leaks) {
      console.log(`  FAIL: ${r.leaks} chunks of pages the actor can't view`);
      failed = true;
    }
  }
  await db.$disconnect();
  if (failed) process.exit(1);
}

void main();
