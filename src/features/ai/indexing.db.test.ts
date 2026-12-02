import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import { setOverrides } from "@/features/docs/permissions";
import type { PMDoc } from "@/features/docs/content/types";
import { setPageMeta } from "@/features/docs/service/metadata";
import { savePage } from "@/features/docs/service/revisions";
import { restoreEntity } from "@/features/docs/service/recycle";
import { createBook, createPage, deleteEntity } from "@/features/docs/service/structure";
import { SearchInput } from "@/features/docs/search/parse";
import { systemActor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";
import { hybridSearchDocs } from "./hybrid-search";
import { embedPendingChunks, indexPage, reindexAll } from "./indexing";
import { retrieveChunks } from "./retrieval";

const enqueued = vi.hoisted(() => [] as Array<{ job: string; data: unknown; opts?: { jobId?: string } }>);
vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async (_q: string, job: string, data: unknown, opts?: { jobId?: string }) => {
    enqueued.push({ job, data, opts });
    return "job-id";
  },
}));

/** The AI index (PLAN.md §12.2-12.4): chunks, embeddings, Sensitive pages, retrieval. */
const PORT = 4730;
const URL_ = `http://localhost:${PORT}`;
let proc: ChildProcess;

const km = testActor(["KNOWLEDGE_MANAGER"]);
const agent = testActor(["AGENT"]);
const admin = testActor(["ADMIN"]);

const doc = (blocks: Array<[string, string, "h" | "p"]>, extra: PMDoc["content"] = []): PMDoc => ({
  type: "doc",
  content: [
    ...blocks.map(([id, text, kind]) =>
      kind === "h"
        ? { type: "heading", attrs: { level: 2, id }, content: [{ type: "text", text }] }
        : { type: "paragraph", attrs: { id }, content: [{ type: "text", text }] },
    ),
    ...extra,
  ],
});

async function publish(bookId: string, title: string, content: PMDoc) {
  const p = await createPage(agent, { bookId, title });
  await savePage(km, { pageId: p.id, title, content, editorMode: "WYSIWYG", submit: false });
  return p;
}

const sent = async () => JSON.stringify(await (await fetch(`${URL_}/_test/requests`)).json());

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  process.env.AI_ANTHROPIC_URL = URL_;
  process.env.AI_VOYAGE_URL = URL_;
  resetConfigForTests();
  proc = spawn(process.execPath, ["docker/dev/ai/server.mjs"], {
    env: { ...process.env, AI_STANDIN_PORT: String(PORT) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${URL_}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 100));
  }
}, 30_000);
afterAll(() => proc?.kill());

let book: { id: string; slug: string };

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  enqueued.length = 0;
  await fetch(`${URL_}/_test/reset`, { method: "POST" });
  const actor = systemActor();
  await mutate(actor, async (tx) => {
    await setStoredSecret(tx, actor, "anthropic_api_key", "test-key");
    await setStoredSecret(tx, actor, "voyage_api_key", "test-key");
    await writeSetting(tx, actor, "ai.enabled", true);
  });
  clearSettingsCache();
  const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "infrastructure" } });
  book = await createBook(agent, { name: "Scale house", shelfIds: [shelf.id] });
});

const chunksOf = (pageId: string) => db.docChunk.findMany({ where: { pageId }, orderBy: { position: "asc" } });
const embeddings = async (pageId: string) =>
  (
    await db.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM vec.doc_chunk_embeddings e JOIN doc_chunks c ON c.id = e.chunk_id WHERE c.page_id = ${pageId}::uuid`
  )[0]!.n;

describe("indexing", () => {
  it("queues a debounced re-index on publish, then chunks and embeds the page", async () => {
    const page = await publish(
      book.id,
      "Restart the scale indicator",
      doc([
        ["h1", "Steps", "h"],
        ["p1", "Hold the zero key for five seconds to restart the scale indicator.", "p"],
      ]),
    );
    expect(enqueued).toContainEqual(
      expect.objectContaining({
        job: "indexPage",
        data: { pageId: page.id },
        opts: expect.objectContaining({ jobId: `index-${page.id}` }),
      }),
    );
    expect(await indexPage(page.id)).toEqual({ chunks: 1, rewritten: 1, removed: 0 });
    const [chunk] = await chunksOf(page.id);
    expect(chunk).toMatchObject({ anchor: "h1", anchors: ["h1", "p1"], headingPath: "Steps", embeddedAt: null });
    expect(chunk!.contextPrefix).toBe("Infrastructure > Scale house > Restart the scale indicator > Steps");

    expect(await embedPendingChunks()).toBe(1);
    expect(await embeddings(page.id)).toBe(1n);
    // Unchanged on the next run: nothing rewritten or embedded again.
    expect(await indexPage(page.id)).toEqual({ chunks: 1, rewritten: 0, removed: 0 });
    expect(await embedPendingChunks()).toBe(0);
  });

  it("re-embeds only a chunk whose text changed", async () => {
    const big = (w: string) => Array.from({ length: 250 }, () => w).join(" ");
    const page = await publish(
      book.id,
      "Printers",
      doc([
        ["a", "Labels", "h"],
        ["a1", big("label"), "p"],
        ["b", "Ribbons", "h"],
        ["b1", big("ribbon"), "p"],
      ]),
    );
    await reindexAll();
    const before = await chunksOf(page.id);
    expect(before).toHaveLength(2);
    await savePage(km, {
      pageId: page.id,
      title: "Printers",
      content: doc([
        ["a", "Labels", "h"],
        ["a1", big("label"), "p"],
        ["b", "Ribbons", "h"],
        ["b1", big("toner"), "p"],
      ]),
      editorMode: "WYSIWYG",
      submit: false,
    });
    expect(await indexPage(page.id)).toMatchObject({ chunks: 2, rewritten: 1 });
    const after = await chunksOf(page.id);
    expect(after[0]!.embeddedAt).toEqual(before[0]!.embeddedAt); // kept
    expect(after[1]!.embeddedAt).toBeNull(); // waiting for its new embedding
    expect(await embedPendingChunks()).toBe(1);
  });
});

describe("Sensitive pages and deletion (PLAN §12.1 H, §12.4 criterion 1)", () => {
  it("never chunk, embed or send a Sensitive page, nor its text through an include", async () => {
    const secret = await publish(
      book.id,
      "Scale PC admin",
      doc([["s1", "The admin login is scaleadmin with ZEBRA-CRIMSON-42.", "p"]]),
    );
    await setPageMeta(km, { pageId: secret.id, isSensitive: true });
    await publish(
      book.id,
      "Scale PC setup",
      doc(
        [["o1", "Join the scale PC to the domain, then sign in as the local admin.", "p"]],
        [{ type: "include", attrs: { id: "inc1", pageId: secret.id, anchor: "s1", label: "admin login" } }],
      ),
    );
    await reindexAll();
    expect(await chunksOf(secret.id)).toEqual([]);
    const all = JSON.stringify(await db.docChunk.findMany());
    expect(all).not.toContain("ZEBRA-CRIMSON-42");
    expect(await sent()).not.toContain("ZEBRA-CRIMSON-42");
    expect(JSON.stringify(await db.aiCallLog.findMany())).not.toContain(secret.id);
  });

  it("drops a page's chunks and embeddings in the same transaction that marks it Sensitive or deletes it", async () => {
    const page = await publish(book.id, "VPN", doc([["v1", "Use the FortiClient VPN profile named Mercer.", "p"]]));
    await reindexAll();
    expect(await embeddings(page.id)).toBe(1n);
    await setPageMeta(km, { pageId: page.id, isSensitive: true });
    expect(await chunksOf(page.id)).toEqual([]);
    expect(await embeddings(page.id)).toBe(0n);

    await setPageMeta(admin, { pageId: page.id, isSensitive: false });
    expect(enqueued.at(-1)).toMatchObject({ job: "indexPage", data: { pageId: page.id } });
    await indexPage(page.id);
    expect(await chunksOf(page.id)).toHaveLength(1);

    await deleteEntity(km, { type: "BOOK", id: book.id });
    expect(await chunksOf(page.id)).toEqual([]);
    await restoreEntity(admin, { type: "BOOK", id: book.id });
    expect(enqueued.at(-1)).toMatchObject({ job: "indexPage", data: { pageId: page.id } });
  });
});

describe("retrieval", () => {
  it("finds chunks by keyword and by meaning, merged, best first", async () => {
    const restart = await publish(
      book.id,
      "Restart the scale indicator",
      doc([["r1", "Hold the zero key for five seconds to restart the indicator.", "p"]]),
    );
    await publish(
      book.id,
      "Order toner",
      doc([["t1", "Toner for the office printers comes from the supplies catalog.", "p"]]),
    );
    await reindexAll();
    const [top] = await retrieveChunks(agent, "how do I restart the indicator");
    expect(top).toMatchObject({ pageId: restart.id, anchor: "r1", pageTitle: "Restart the scale indicator" });
    expect(top!.similarity).not.toBeNull();
  });

  it("returns only pages the person can see, never Sensitive ones, even if chunks exist", async () => {
    const restricted = await publish(
      book.id,
      "Firewall admin",
      doc([["f1", "FortiGate admin access goes through the jump host.", "p"]]),
    );
    await setOverrides(km, {
      entity: { type: "PAGE", id: restricted.id },
      grants: [
        { principalType: "ROLE", role: "KNOWLEDGE_MANAGER", view: true, create: true, update: true, delete: true },
      ],
    });
    await reindexAll();
    expect((await retrieveChunks(km, "FortiGate admin jump host")).map((c) => c.pageId)).toContain(restricted.id);
    expect((await retrieveChunks(agent, "FortiGate admin jump host")).map((c) => c.pageId)).not.toContain(
      restricted.id,
    );

    // A chunk left behind for a Sensitive page (it shouldn't exist) is still never returned.
    await db.page.update({ where: { id: restricted.id }, data: { isSensitive: true } });
    expect((await retrieveChunks(km, "FortiGate admin jump host")).map((c) => c.pageId)).not.toContain(restricted.id);
  });

  it("adds pages found only by meaning to the search page's first results", async () => {
    // All three words must match for the keyword search; the second page has two of them.
    await publish(book.id, "Zebra printer setup", doc([["z1", "Set up the zebra printer ribbon and labels.", "p"]]));
    const ribbon = await publish(
      book.id,
      "Ribbon sizes",
      doc([["z2", "Zebra ribbon widths for the scale house.", "p"]]),
    );
    await reindexAll();
    const r = await hybridSearchDocs(agent, SearchInput.parse({ q: "zebra printer ribbon" }));
    expect(r.semantic).toBe(true);
    expect(r.results.map((x) => x.title)).toEqual(["Zebra printer setup", "Ribbon sizes"]);
    expect(r.results[1]!.url).toBe(`/books/${book.slug}/page/ribbon-sizes#z2`);
    expect(r.results[1]!.id).toBe(ribbon.id);
  });
});
