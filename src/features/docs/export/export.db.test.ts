import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { startFakeClamd } from "../../../../tests/fake-clamd.mjs";
import { bootstrap } from "../../../../scripts/bootstrap";
import { resetConfigForTests } from "@/server/config";
import { loadActor } from "@/server/load-actor";
import { db } from "@/server/db";
import type { PMDoc } from "../content/types";
import { setOverrides } from "../permissions";
import { openForDownload, scanAttachment, uploadAttachment } from "../service/attachments";
import { setPageMeta } from "../service/metadata";
import { savePage } from "../service/revisions";
import { createBook, createChapter, createPage } from "../service/structure";
import { collectExport } from "./collect";
import { purgeExpiredExports, requestExport, runExportJob } from "./jobs";
import { renderExport } from "./render";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

const km = testActor(["KNOWLEDGE_MANAGER"]);
const agent = testActor(["AGENT"]);
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const GOTENBERG = process.env.TEST_GOTENBERG_URL ?? "http://localhost:3100";
const gotenbergUp = await fetch(`${GOTENBERG}/health`, { signal: AbortSignal.timeout(1500) })
  .then((r) => r.ok)
  .catch(() => false);

let clamd: { port: number; close: () => void };
let filesRoot: string;

beforeAll(async () => {
  clamd = await startFakeClamd(0);
  filesRoot = await mkdtemp(join(tmpdir(), "ithub-export-"));
  Object.assign(process.env, {
    CLAMAV_HOST: "127.0.0.1",
    CLAMAV_PORT: String(clamd.port),
    FILES_ROOT: filesRoot,
    GOTENBERG_URL: GOTENBERG,
    APP_URL: "https://ithub.example.com",
  });
  resetConfigForTests();
});
afterAll(async () => {
  clamd.close();
  await rm(filesRoot, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
});

const p = (id: string, text: string, marks?: PMDoc["content"][number]["marks"]) => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text, ...(marks ? { marks } : {}) }],
});

async function publish(bookId: string, title: string, content: PMDoc["content"], chapterId?: string) {
  const page = await createPage(km, { bookId, title, chapterId });
  await savePage(km, {
    pageId: page.id,
    title,
    content: { type: "doc", content },
    editorMode: "WYSIWYG",
    submit: false,
  });
  return page;
}

/** Book "Plant Network": intro page, chapter "Switches" with two pages (one KM-only), an image and links. */
async function setup() {
  const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "network" } });
  const book = await createBook(km, { name: "Plant Network", description: "LAN at the plants.", shelfIds: [shelf.id] });
  const chapter = await createChapter(km, { bookId: book.id, name: "Switches" });
  const secret = await publish(
    book.id,
    "Switch passwords",
    [p("pSecret", "enable secret is in the vault")],
    chapter.id,
  );
  await setOverrides(km, {
    entity: { type: "PAGE", id: secret.id },
    grants: [
      { principalType: "ROLE", role: "KNOWLEDGE_MANAGER", view: true, create: true, update: true, delete: true },
    ],
  });
  const stack = await publish(book.id, "Stacking", [p("pStack", "Use the rear stacking cables.")], chapter.id);
  const intro = await publish(book.id, "Overview", [p("pTmp", "placeholder")]);
  const img = await uploadAttachment(km, {
    pageId: intro.id,
    file: new File([PNG], "rack.png", { type: "image/png" }),
  });
  await scanAttachment(img.id);
  await savePage(km, {
    pageId: intro.id,
    title: "Overview",
    editorMode: "WYSIWYG",
    submit: false,
    content: {
      type: "doc",
      content: [
        p("pIntro", "See stacking", [
          {
            type: "link",
            attrs: { href: "/books/plant-network/page/stacking#pStack", pageId: stack.id, anchor: "pStack" },
          },
        ]),
        { type: "image", attrs: { src: `/api/files/${img.id}`, alt: "rack" } },
        { type: "include", attrs: { id: "inc1", pageId: secret.id, anchor: "pSecret", label: "secret" } },
        p("pExt", "Vendor portal", [{ type: "link", attrs: { href: "https://vendor.example.com/" } }]),
      ],
    },
  });
  return { book, chapter, intro, stack, secret, img };
}

describe("exports", () => {
  it("collects only what the viewer can see, in book order, with includes resolved for them", async () => {
    const { book } = await setup();
    const forAgent = await collectExport(agent, { type: "BOOK", id: book.id });
    expect(forAgent.sections.map((s) => [s.chapter?.name ?? null, s.pages.map((x) => x.title)])).toEqual([
      ["Switches", ["Stacking"]],
      [null, ["Overview"]],
    ]);
    expect(forAgent.skipped).toBe(1);
    const overview = forAgent.sections[1]!.pages[0]!;
    expect(overview.html).toContain("Included content you don't have access to.");
    expect(overview.html).not.toContain("enable secret");
    expect(JSON.stringify(overview.doc)).toContain("Included content you don't have access to.");

    const forKm = await collectExport(km, { type: "BOOK", id: book.id });
    expect(forKm.skipped).toBe(0);
    expect(forKm.sections[1]!.pages[0]!.html).toContain("enable secret is in the vault");
  });

  it("HTML: self-contained (inlined image and styles), links kept inside the export, audited", async () => {
    const { book, stack } = await setup();
    const file = await renderExport(agent, { type: "BOOK", id: book.id }, "HTML");
    expect(file).toMatchObject({ filename: "plant-network.html", contentType: "text/html; charset=utf-8" });
    const html = Buffer.from(file.body).toString();
    expect(html).toContain("<style>");
    expect(html).toMatch(/<img[^>]+src="data:image\/png;base64,/);
    expect(html).not.toContain("/api/files/");
    expect(html).toContain('href="#pStack"');
    expect(html).toContain(`id="page-${stack.id}"`);
    expect(html).toContain('href="https://vendor.example.com/"');
    expect(html).not.toContain("Switch passwords");
    expect(html).toContain("1 page is not included");
    const ev = await db.auditEvent.findFirstOrThrow({ where: { action: "docs.export" } });
    expect(ev.after).toMatchObject({ format: "HTML", pages: 2, skipped: 1 });
  });

  it("Markdown: a single page is one .md; chapters and books are a zip with images and relative links", async () => {
    const { book, intro } = await setup();
    const single = await renderExport(agent, { type: "PAGE", id: intro.id }, "MARKDOWN");
    expect(single.filename).toBe("overview.md");
    const md = Buffer.from(single.body).toString();
    expect(md).toMatch(/^# Overview\n/);
    expect(md).toContain("https://ithub.example.com/books/plant-network/page/stacking#pStack");
    expect(md).toContain("https://ithub.example.com/api/files/");

    const zip = await renderExport(agent, { type: "BOOK", id: book.id }, "MARKDOWN");
    expect(zip.filename).toBe("plant-network.zip");
    const files = unzipSync(zip.body);
    const names = Object.keys(files).sort();
    expect(names).toHaveLength(4);
    expect(names).toEqual(
      expect.arrayContaining([
        "plant-network/01-switches/01-stacking.md",
        "plant-network/02-overview.md",
        "plant-network/README.md",
        expect.stringMatching(/^plant-network\/images\/[0-9a-f]{8}-rack\.png$/),
      ]),
    );
    const overview = strFromU8(files["plant-network/02-overview.md"]!);
    expect(overview).toContain("](01-switches/01-stacking.md#pStack)");
    expect(overview).toMatch(/!\[rack\]\(images\/[0-9a-f]{8}-rack\.png\)/);
    expect(strFromU8(files["plant-network/README.md"]!)).toContain("- [Stacking](01-switches/01-stacking.md)");
  });

  it("marks Sensitive pages and lists them in the audit event", async () => {
    const { stack, chapter } = await setup();
    await setPageMeta(km, { pageId: stack.id, isSensitive: true });
    const html = Buffer.from((await renderExport(km, { type: "CHAPTER", id: chapter.id }, "HTML")).body).toString();
    expect(html).toContain('class="sensitive"');
    const ev = await db.auditEvent.findFirstOrThrow({ where: { action: "docs.export" } });
    expect((ev.after as { sensitivePageIds: string[] }).sensitivePageIds).toEqual([stack.id]);
  });

  it.runIf(gotenbergUp)("PDF through Gotenberg", async () => {
    const { intro } = await setup();
    const pdf = await renderExport(agent, { type: "PAGE", id: intro.id }, "PDF");
    expect(pdf.filename).toBe("overview.pdf");
    expect(Buffer.from(pdf.body.subarray(0, 5)).toString()).toBe("%PDF-");
  });

  it("book exports run as a job; only the requester can download, until it expires", async () => {
    const { book } = await setup();
    // The worker rebuilds the requester from the database, so this needs a real user.
    const user = await db.user.create({ data: { name: "Alex Agent", email: "alex@example.com", roles: ["AGENT"] } });
    const agent = (await loadActor(user.id))!;
    const job = await requestExport(agent, { type: "BOOK", id: book.id, format: "MARKDOWN" });
    expect(job.status).toBe("QUEUED");
    await runExportJob(job.id);
    const done = await db.exportJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.status).toBe("DONE");
    const { attachment } = await openForDownload(agent, done.attachmentId!);
    expect(attachment).toMatchObject({ kind: "EXPORT", filename: "plant-network.zip" });
    await expect(openForDownload(km, done.attachmentId!)).rejects.toMatchObject({ status: 404 });

    await db.attachment.update({ where: { id: done.attachmentId! }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(openForDownload(agent, done.attachmentId!)).rejects.toMatchObject({ status: 410 });
    expect(await purgeExpiredExports()).toEqual({ deleted: 1 });
    expect((await db.attachment.findUniqueOrThrow({ where: { id: done.attachmentId! } })).deletedAt).not.toBeNull();
  });
});
