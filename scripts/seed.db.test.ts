import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../tests/db";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { loadActor } from "@/server/load-actor";
import { visibleIds } from "@/server/authz";
import { searchDocs } from "@/features/docs/search/service";
import { SearchInput } from "@/features/docs/search/parse";
import { staleReport } from "@/features/docs/service/metadata";
import { DEMO_BOOKS, DEMO_PAGE_COUNT } from "./lib/demo-content";
import { seedDemo } from "./seed";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

describe("pnpm db:seed (demo data)", () => {
  let filesRoot: string;
  beforeAll(async () => {
    filesRoot = await mkdtemp(join(tmpdir(), "ithub-seed-"));
    process.env.FILES_ROOT = filesRoot;
    resetConfigForTests();
    await resetDb();
    await ensureSystemUsers();
    await seedDemo();
  }, 120_000);
  afterAll(() => rm(filesRoot, { recursive: true, force: true }));

  it("loads 13 books and about 60 published pages across the 7 shelves", async () => {
    expect(DEMO_BOOKS).toHaveLength(13);
    expect(DEMO_PAGE_COUNT).toBeGreaterThanOrEqual(55);
    expect(await db.book.count()).toBe(13);
    expect(await db.page.count({ where: { status: "PUBLISHED" } })).toBe(DEMO_PAGE_COUNT);
    expect(await db.shelf.count({ where: { books: { some: {} } } })).toBe(7);
    expect(await db.site.count()).toBe(6);
  });

  it("is realistic to work with: owners, overdue reviews, tags, Sensitive, include, files, a review", async () => {
    const km = (await loadActor((await db.user.findUniqueOrThrow({ where: { email: "km@ithub.test" } })).id))!;
    const stale = await staleReport(km);
    expect(stale.filter((r) => r.status === "overdue").length).toBeGreaterThanOrEqual(3);
    expect(await db.page.count({ where: { isSensitive: true } })).toBe(2);
    expect(await db.tagging.count()).toBeGreaterThan(60);
    expect(await db.pageRevision.count({ where: { html: { contains: "data-include=" } } })).toBe(1);
    expect(await db.attachment.count()).toBe(2);
    expect(await db.pageRevision.count({ where: { state: "IN_REVIEW" } })).toBe(1);
    expect(await db.pageFeedback.count()).toBe(2);
    const hits = await searchDocs(km, SearchInput.parse({ q: "blank weights" }));
    expect(hits.results[0]?.title).toBe("Known error: tickets print blank weights");
  });

  it("keeps the security book to Knowledge Managers and the IT-Security group", async () => {
    const id = async (email: string) => (await db.user.findUniqueOrThrow({ where: { email } })).id;
    const book = await db.book.findFirstOrThrow({ where: { name: "Security operations" } });
    const agent = (await loadActor(await id("agent@ithub.test")))!;
    const sam = (await loadActor(await id("secagent@ithub.test")))!;
    const requester = (await loadActor(await id("requester@ithub.test")))!;
    expect((await visibleIds(agent, "BOOK")).has(book.id)).toBe(false);
    expect((await visibleIds(sam, "BOOK")).has(book.id)).toBe(true);
    expect((await visibleIds(requester, "BOOK")).size).toBe(2); // Employee Help books only
  });

  it("runs once", async () => {
    const before = await db.page.count();
    await seedDemo();
    expect(await db.page.count()).toBe(before);
  });
});
