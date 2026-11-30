import { beforeEach, describe, expect, it } from "vitest";
import { testActor } from "../../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { db } from "@/server/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { KITCHEN_SINK } from "../content/fixtures";
import type { PMDoc } from "../content/types";
import { approveRevision, rejectRevision, restoreRevision, reviewQueue, savePage } from "./revisions";
import { createBook, createPage } from "./structure";

const km = testActor(["KNOWLEDGE_MANAGER"]);
const agent = testActor(["AGENT"]);

const docWith = (text: string): PMDoc => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2, id: "hTop" }, content: [{ type: "text", text: "Top" }] },
    { type: "paragraph", content: [{ type: "text", text }] },
  ],
});

async function setup() {
  const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "network" } });
  const book = await createBook(agent, { name: "Rev Book", shelfIds: [shelf.id] });
  const page = await createPage(agent, { bookId: book.id, title: "Rev Page" });
  return { book, page };
}

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
});

describe("save / review / publish", () => {
  it("knowledge managers publish directly; blocks and links are indexed", async () => {
    const { page } = await setup();
    const r = await savePage(km, {
      pageId: page.id,
      title: "Rev Page",
      content: KITCHEN_SINK,
      editorMode: "WYSIWYG",
      submit: false,
    });
    expect(r).toMatchObject({ version: 1, state: "PUBLISHED", live: true });
    const p = await db.page.findUniqueOrThrow({ where: { id: page.id }, include: { publishedRevision: true } });
    expect(p.status).toBe("PUBLISHED");
    expect(p.publishedRevision!.html).toContain('id="hIntro"');
    expect(p.reviewDueAt).not.toBeNull();
    expect(await db.pageBlock.count({ where: { pageId: page.id } })).toBeGreaterThan(5);
    expect(await db.auditEvent.count({ where: { action: "page.publish" } })).toBe(1);
  });

  it("agents: draft, then submit; KM approves; edits to a published page stay pending", async () => {
    const { page } = await setup();
    const d = await savePage(agent, {
      pageId: page.id,
      title: "Rev Page",
      content: docWith("v1"),
      editorMode: "WYSIWYG",
      submit: false,
    });
    expect(d.state).toBe("DRAFT");
    const s = await savePage(agent, {
      pageId: page.id,
      title: "Rev Page",
      content: docWith("v2"),
      editorMode: "WYSIWYG",
      submit: true,
    });
    expect(s.state).toBe("IN_REVIEW");
    expect((await db.pageRevision.findUniqueOrThrow({ where: { id: d.revisionId } })).state).toBe("SUPERSEDED");
    expect((await reviewQueue(km)).map((r) => r.id)).toEqual([s.revisionId]);
    await approveRevision(km, { revisionId: s.revisionId });
    let p = await db.page.findUniqueOrThrow({ where: { id: page.id } });
    expect(p).toMatchObject({ status: "PUBLISHED", publishedRevisionId: s.revisionId, pendingRevisionId: null });

    const e = await savePage(agent, {
      pageId: page.id,
      title: "Renamed",
      content: docWith("v3"),
      editorMode: "WYSIWYG",
      baseRevisionId: s.revisionId,
      submit: false,
    });
    expect(e.state).toBe("IN_REVIEW");
    p = await db.page.findUniqueOrThrow({ where: { id: page.id } });
    expect(p).toMatchObject({ publishedRevisionId: s.revisionId, pendingRevisionId: e.revisionId, title: "Rev Page" }); // live unchanged
    await rejectRevision(km, { revisionId: e.revisionId, comment: "Needs a source" });
    p = await db.page.findUniqueOrThrow({ where: { id: page.id } });
    expect(p).toMatchObject({ status: "PUBLISHED", pendingRevisionId: null, publishedRevisionId: s.revisionId });
  });

  it("restore creates a new revision from an old one", async () => {
    const { page } = await setup();
    const v1 = await savePage(km, {
      pageId: page.id,
      title: "Rev Page",
      content: docWith("first"),
      editorMode: "WYSIWYG",
      submit: false,
    });
    await savePage(km, {
      pageId: page.id,
      title: "Rev Page",
      content: docWith("second"),
      editorMode: "WYSIWYG",
      baseRevisionId: v1.revisionId,
      submit: false,
    });
    const r = await restoreRevision(km, { pageId: page.id, revisionId: v1.revisionId });
    expect(r).toMatchObject({ version: 3, state: "PUBLISHED" });
    const rev = await db.pageRevision.findUniqueOrThrow({ where: { id: r.revisionId } });
    expect(rev.text).toContain("first");
    expect(rev.restoredFromId).toBe(v1.revisionId);
  });

  it("refuses to overwrite a newer published version (stale base)", async () => {
    const { page } = await setup();
    const v1 = await savePage(km, {
      pageId: page.id,
      title: "Rev Page",
      content: docWith("a"),
      editorMode: "WYSIWYG",
      submit: false,
    });
    await savePage(km, {
      pageId: page.id,
      title: "Rev Page",
      content: docWith("b"),
      editorMode: "WYSIWYG",
      baseRevisionId: v1.revisionId,
      submit: false,
    });
    await expect(
      savePage(agent, {
        pageId: page.id,
        title: "Rev Page",
        content: docWith("c"),
        editorMode: "WYSIWYG",
        baseRevisionId: v1.revisionId,
        submit: true,
      }),
    ).rejects.toThrow(/published by someone else/);
  });

  it("accepts the editor's JSON shape (null ids, extra attrs)", async () => {
    const { page } = await setup();
    const fromEditor: PMDoc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { id: null, level: 2 }, content: [{ type: "text", text: "Symptoms" }] },
        { type: "paragraph", attrs: { id: null }, content: [{ type: "text", text: "Blank weights." }] },
        {
          type: "callout",
          attrs: { id: null, variant: "warning" },
          content: [{ type: "paragraph", attrs: { id: null }, content: [{ type: "text", text: "After hours." }] }],
        },
      ],
    };
    const r = await savePage(km, {
      pageId: page.id,
      title: "Rev Page",
      content: fromEditor,
      editorMode: "WYSIWYG",
      submit: false,
    });
    expect(r.state).toBe("PUBLISHED");
  });
});
