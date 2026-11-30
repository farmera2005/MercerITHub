/**
 * Search benchmark (PLAN.md §5.5, Phase 1 acceptance): 200 mixed queries against the perf
 * database (pnpm seed:perf), as an Agent and as a group-restricted Requester. Reports p50/p95/max
 * server time (the full searchDocs call: query, permission filter, snippets, hydration) and
 * exits non-zero if either p95 is 300 ms or more, if a restricted user ever gets a result they
 * can't view, or if page results stop linking to the matching paragraph.
 *
 *   pnpm seed:perf && pnpm bench:search
 */
import "dotenv/config";
import { principalKeysFor, type Actor } from "@/server/actor";
import { visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import { SearchInput } from "@/features/docs/search/parse";
import { searchDocs } from "@/features/docs/search/service";
import type { Role } from "@/generated/prisma/enums";
import { rng, SEARCH_TERMS } from "./lib/doc-gen";
import { PERF_GROUP, perfDatabaseUrl } from "./seed-perf-config";

const QUERIES = 200;
const WARMUP = 20;
const BUDGET_MS = 300;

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

/** A deterministic mix: single terms, pairs, phrases, commands, operators and misses. */
function queries(): Array<{ q: string; type?: "page" | "chapter" | "book"; tag?: string }> {
  const r = rng(42);
  const t = SEARCH_TERMS;
  const out: Array<{ q: string; type?: "page" | "chapter" | "book"; tag?: string }> = [];
  while (out.length < QUERIES) {
    switch (out.length % 10) {
      case 0:
        out.push({ q: r.pick(t.systems) });
        break;
      case 1:
        out.push({ q: `${r.pick(t.systems)} ${r.pick(t.words)}` });
        break;
      case 2:
        out.push({ q: r.pick(t.phrases) });
        break;
      case 3:
        out.push({ q: r.pick(t.commands) });
        break;
      case 4:
        out.push({ q: `${r.pick(t.words)} ${r.pick(t.sites)}` });
        break;
      case 5:
        out.push({ q: r.pick(t.words), type: "page" });
        break;
      case 6:
        out.push({ q: r.pick(t.words), tag: `site=${r.pick(t.sites)}` });
        break;
      case 7:
        out.push({ q: `${r.pick(t.words)} -${r.pick(t.words)}` });
        break;
      case 8:
        out.push({ q: `${r.pick(t.words)} OR ${r.pick(t.words)} restart` });
        break;
      default:
        out.push({ q: `zzqx${out.length}` }); // no results
    }
  }
  return out;
}

const pct = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;

async function run(who: Actor, list: ReturnType<typeof queries>) {
  const times: number[] = [];
  const allowed = await visibleIds(who, "PAGE");
  let leaks = 0;
  let pageHits = 0;
  let anchored = 0;
  for (let i = 0; i < WARMUP; i++) await searchDocs(who, SearchInput.parse(list[i % list.length]));
  for (const input of list) {
    const t0 = performance.now();
    const res = await searchDocs(who, SearchInput.parse(input));
    times.push(performance.now() - t0);
    for (const r of res.results) {
      if (r.type !== "page") continue;
      pageHits++;
      if (r.url.includes("#")) anchored++;
      if (!allowed.has(r.id)) leaks++;
    }
  }
  const sorted = [...times].sort((a, b) => a - b);
  return {
    p50: pct(sorted, 50),
    p95: pct(sorted, 95),
    max: sorted[sorted.length - 1]!,
    leaks,
    pageHits,
    anchoredShare: pageHits ? anchored / pageHits : 0,
    visiblePages: allowed.size,
  };
}

async function main() {
  process.env.DATABASE_URL = perfDatabaseUrl();
  const pages = await db.page.count({ where: { deletedAt: null, publishedRevisionId: { not: null } } });
  if (pages < 2000) throw new Error(`The perf database has ${pages} published pages; run pnpm seed:perf first.`);
  const group = await db.group.findFirstOrThrow({ where: { name: PERF_GROUP } });
  const list = queries();
  const results = {
    agent: await run(actor("bench agent", ["AGENT"]), list),
    "group-restricted requester": await run(actor("bench requester", [], [group.id]), list),
  };
  const fmt = (n: number) => `${n.toFixed(1)} ms`.padStart(10);
  console.log(`\nSearch benchmark: ${pages} pages, ${QUERIES} queries per actor (after ${WARMUP} warm-up)\n`);
  console.log(
    `${"actor".padEnd(28)}${"p50".padStart(10)}${"p95".padStart(10)}${"max".padStart(10)}  visible  page hits  #anchor`,
  );
  let failed = false;
  for (const [name, r] of Object.entries(results)) {
    console.log(
      `${name.padEnd(28)}${fmt(r.p50)}${fmt(r.p95)}${fmt(r.max)}  ${String(r.visiblePages).padStart(7)}  ${String(r.pageHits).padStart(9)}  ${(r.anchoredShare * 100).toFixed(0).padStart(6)}%`,
    );
    if (r.p95 >= BUDGET_MS) {
      console.log(`  FAIL: p95 ${r.p95.toFixed(1)} ms is not under ${BUDGET_MS} ms`);
      failed = true;
    }
    if (r.leaks > 0) {
      console.log(`  FAIL: ${r.leaks} results the actor can't view`);
      failed = true;
    }
    if (r.pageHits > 0 && r.anchoredShare < 0.9) {
      console.log(`  FAIL: only ${(r.anchoredShare * 100).toFixed(0)}% of page results link to a paragraph`);
      failed = true;
    }
  }
  console.log(failed ? "\nFAILED" : `\nPASS: p95 under ${BUDGET_MS} ms for both actors`);
  return failed;
}

main()
  .then(async (failed) => {
    await db.$disconnect();
    process.exit(failed ? 1 : 0);
  })
  .catch(async (err) => {
    console.error(err);
    await db.$disconnect();
    process.exit(1);
  });
