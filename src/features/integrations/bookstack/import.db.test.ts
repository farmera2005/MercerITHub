import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { startFakeClamd } from "../../../../tests/fake-clamd.mjs";
import { bootstrap } from "../../../../scripts/bootstrap";
import { systemActor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { openForDownload, scanAttachment } from "@/features/docs/service/attachments";
import { BookStackClient } from "./client";
import { importFromBookStack, type ImportReport } from "./importer";

/**
 * Acceptance criterion 2 against the pre-v23 BookStack fixture (docker/test/bookstack):
 * hierarchy, images and internal links intact; a re-run creates no duplicates.
 * Runs only when BOOKSTACK_URL is set (the bookstack-import CI job, or locally after
 *   docker compose -f docker/test/bookstack/compose.yaml up -d --wait && node docker/test/bookstack/seed.mjs).
 */
const URL_ = process.env.BOOKSTACK_URL;

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id", // scans are run by the test below
}));

const client = () =>
  new BookStackClient({
    baseUrl: URL_!,
    tokenId: process.env.BOOKSTACK_TOKEN_ID ?? "ithubfixturetokenid0000000000000",
    tokenSecret: process.env.BOOKSTACK_TOKEN_SECRET ?? "ithubfixturesecret00000000000000",
    perMinute: 3000,
  });

const pageBySlugs = (bookSlug: string, pageSlug: string) =>
  db.page.findFirst({
    where: { slug: pageSlug, book: { slug: bookSlug }, deletedAt: null },
    include: { publishedRevision: true },
  });

describe.runIf(!!URL_)("BookStack import (pre-v23 fixture)", () => {
  let clamd: { port: number; close: () => void };
  let filesRoot: string;
  let first: ImportReport;

  beforeAll(async () => {
    clamd = await startFakeClamd(0);
    filesRoot = await mkdtemp(join(tmpdir(), "ithub-bsimport-"));
    Object.assign(process.env, { CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: String(clamd.port), FILES_ROOT: filesRoot });
    resetConfigForTests();
    await resetDb();
    await ensureSystemUsers();
    await bootstrap();
  });
  afterAll(async () => {
    clamd.close();
    await rm(filesRoot, { recursive: true, force: true });
  });

  it("a dry run reports what would happen and writes nothing", async () => {
    const before = await db.book.count();
    const r = await importFromBookStack(client(), { dryRun: true });
    expect(r.source.preV23).toBe(true);
    expect(r.counts.books.created).toBe(3);
    expect(r.counts.pages.created).toBe(6);
    expect(r.counts.images.created).toBe(2);
    expect(await db.book.count()).toBe(before);
    expect(await db.externalRef.count()).toBe(0);
  });

  it("imports the hierarchy, tags, attachments and order", async () => {
    first = await importFromBookStack(client());
    // Run the virus scans the worker would run.
    for (const a of await db.attachment.findMany({ where: { scanStatus: "PENDING" } })) await scanAttachment(a.id);

    expect(first.counts).toMatchObject({
      shelves: { created: 2 },
      books: { created: 3 },
      chapters: { created: 2 },
      pages: { created: 6, failed: 0 },
      images: { created: 2, failed: 0 },
      attachments: { created: 1, failed: 0 },
    });
    expect(first.unresolvedLinks).toEqual([]);
    expect(first.notes.join(" ")).toMatch(/permissions/);

    const shelves = await db.shelf.findMany({
      where: { name: { in: ["IT Infrastructure", "Help Desk"] } },
      include: { books: { include: { book: true } } },
      orderBy: { name: "asc" },
    });
    expect(shelves.map((s) => [s.name, s.books.map((b) => b.book.name).sort()])).toEqual([
      ["Help Desk", ["Employee Guides", "Networking"]],
      ["IT Infrastructure", ["Networking", "Servers"]],
    ]);

    const networking = await db.book.findFirstOrThrow({
      where: { name: "Networking" },
      include: {
        chapters: { include: { pages: { orderBy: { sortOrder: "asc" } } } },
        pages: { where: { chapterId: null } },
        taggings: { include: { tag: true } },
      },
    });
    expect(networking.chapters.map((c) => [c.name, c.pages.map((p) => p.title)])).toEqual([
      ["Firewalls", ["FortiGate basics", "VPN setup"]],
    ]);
    expect(networking.pages.map((p) => p.title)).toEqual(["Network overview"]);
    expect(networking.taggings.map((t) => `${t.tag.name}=${t.tag.value}`).sort()).toEqual([
      "owner=Infrastructure",
      "system=FortiGate",
    ]);

    const veeam = await db.page.findFirstOrThrow({
      where: { title: "Veeam jobs" },
      include: {
        attachments: { where: { kind: "FILE" } },
        taggings: { include: { tag: true } },
        publishedRevision: true,
      },
    });
    expect(veeam.status).toBe("PUBLISHED");
    expect(veeam.attachments.map((a) => a.filename)).toEqual(["Backup schedule.csv"]);
    expect(veeam.taggings.map((t) => t.tag.name).sort()).toEqual(["criticality", "system"]);
    expect(veeam.publishedRevision!.html).toContain('href="https://veeam.example.com/"');
    expect(veeam.publishedRevision!.summary).toMatch(/^Imported from BookStack/);

    // Its author's BookStack account was deleted: BookStack sends created_by/updated_by as null.
    const orphan = await db.page.findFirstOrThrow({
      where: { title: "Reset your password" },
      include: { publishedRevision: true },
    });
    expect(orphan.status).toBe("PUBLISHED");
    expect(orphan.publishedRevision!.summary).not.toMatch(/edited by/);
    expect(first.warnings.filter((w) => w.type === "source")).toEqual([]);
  });

  it("every image is stored, scanned and loads", async () => {
    const pages = await db.page.findMany({
      where: { publishedRevisionId: { not: null } },
      include: { publishedRevision: true },
    });
    const ids = pages.flatMap((p) =>
      [...p.publishedRevision!.html.matchAll(/<img[^>]+src="\/api\/files\/([0-9a-f-]{36})"/g)].map((m) => m[1]!),
    );
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      const { attachment, stream } = await openForDownload(systemActor(), id);
      expect(attachment.scanStatus).toBe("CLEAN");
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(Buffer.from(c as Buffer));
      expect(Buffer.concat(chunks).subarray(1, 4).toString()).toBe("PNG");
    }
  });

  it("every internal link and anchor resolves to the right new page", async () => {
    const pages = await db.page.findMany({
      where: { publishedRevisionId: { not: null } },
      include: { publishedRevision: true, book: true },
    });
    let checked = 0;
    for (const p of pages) {
      const doc = new JSDOM(p.publishedRevision!.html).window.document;
      for (const a of [...doc.querySelectorAll("a[href]")]) {
        const href = a.getAttribute("href")!;
        if (/^https?:/.test(href)) {
          expect(href).not.toContain("localhost:6875"); // nothing still points at BookStack
          continue;
        }
        checked++;
        const [path, anchor] = href.split("#");
        if (!path) {
          expect(doc.getElementById(anchor!), `${p.title}: #${anchor}`).not.toBeNull();
          continue;
        }
        let m = /^\/books\/([^/]+)\/page\/([^/]+)$/.exec(path);
        if (m) {
          const target = await pageBySlugs(m[1]!, m[2]!);
          expect(target, `${p.title}: ${href}`).not.toBeNull();
          expect(a.getAttribute("data-page-id")).toBe(target!.id);
          if (anchor) expect(target!.publishedRevision!.html).toContain(`id="${anchor}"`);
          continue;
        }
        m = /^\/books\/([^/]+)\/chapter\/([^/]+)$/.exec(path);
        if (m) {
          expect(await db.chapter.findFirst({ where: { slug: m[2], book: { slug: m[1] } } }), href).not.toBeNull();
          continue;
        }
        m = /^\/books\/([^/]+)$/.exec(path);
        expect(m && (await db.book.findFirst({ where: { slug: m[1] } })), href).toBeTruthy();
      }
    }
    expect(checked).toBeGreaterThanOrEqual(8);

    // The include in the Markdown page points at the FortiGate section, which exists.
    const vpn = await pageBySlugs("networking", "vpn-setup");
    const fortigate = await pageBySlugs("networking", "fortigate-basics");
    expect(vpn!.publishedRevision!.editorMode).toBe("MARKDOWN");
    expect(vpn!.publishedRevision!.html).toContain(`data-include="${fortigate!.id}#bkmrk-admin-steps"`);
    expect(fortigate!.publishedRevision!.html).toContain('id="bkmrk-admin-steps"');
    expect(fortigate!.publishedRevision!.html.match(/data-callout="(\w+)"/g)).toEqual([
      'data-callout="info"',
      'data-callout="warning"',
      'data-callout="danger"',
    ]);
  });

  it("a re-run creates no duplicates; a changed page gets a new revision", async () => {
    const counts = async () => ({
      books: await db.book.count(),
      pages: await db.page.count(),
      revisions: await db.pageRevision.count(),
      attachments: await db.attachment.count(),
      shelves: await db.shelf.count(),
    });
    const before = await counts();
    const again = await importFromBookStack(client());
    expect(again.counts.pages).toMatchObject({ created: 0, updated: 0, unchanged: 6 });
    expect(again.counts.books).toMatchObject({ created: 0, unchanged: 3 });
    expect(await counts()).toEqual(before);

    // Edit one page in BookStack, then re-import.
    const restore = (await client().list("pages", (await import("./client")).BsPage)).find(
      (p) => p.slug === "restore-test",
    )!;
    const res = await fetch(`${URL_}/api/pages/${restore.id}`, {
      method: "PUT",
      headers: {
        authorization: `Token ${process.env.BOOKSTACK_TOKEN_ID ?? "ithubfixturetokenid0000000000000"}:${process.env.BOOKSTACK_TOKEN_SECRET ?? "ithubfixturesecret00000000000000"}`,
        "content-type": "application/json",
      },
      // Same links as the seed (so the link checks above still hold on the next run), new text.
      body: JSON.stringify({
        html: [
          `<p id="bkmrk-steps">Restore one VM every month (checked ${Date.now()}).</p>`,
          `<p id="bkmrk-ext">Vendor docs: <a href="https://helpcenter.veeam.com/">Veeam help center</a>.</p>`,
          `<p id="bkmrk-back">Back to <a href="${URL_}/books/networking/page/fortigate-basics">FortiGate basics</a>.</p>`,
        ].join("\n"),
      }),
    });
    expect(res.ok).toBe(true);
    const third = await importFromBookStack(client());
    expect(third.counts.pages).toMatchObject({ created: 0, updated: 1, unchanged: 5 });
    const page = await pageBySlugs("servers", "restore-test");
    expect(page!.publishedRevision!.version).toBe(2);
    expect(page!.publishedRevision!.html).toContain("checked");
    expect(await db.page.count()).toBe(before.pages);
  });
});
