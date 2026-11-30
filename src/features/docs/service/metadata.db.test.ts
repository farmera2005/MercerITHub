import { beforeEach, describe, expect, it } from "vitest";
import { testActor } from "../../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { db } from "@/server/db";
import { setOverrides } from "../permissions";
import { savePage } from "./revisions";
import { createBook, createPage } from "./structure";
import {
  feedbackReport,
  itemsWithTag,
  ownerCandidates,
  recordSensitiveView,
  savePageDetails,
  setPageMeta,
  setTags,
  staleReport,
  submitFeedback,
  tagIndex,
  tagSuggestions,
} from "./metadata";

const admin = testActor(["ADMIN"]);
const km = testActor(["KNOWLEDGE_MANAGER"]);
const agent = testActor(["AGENT"]);
const requester = testActor([]);

const doc = (text: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text }] }],
});

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
});

async function setup() {
  const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "network" } });
  const book = await createBook(agent, { name: "Meta Book", shelfIds: [shelf.id] });
  const page = await createPage(agent, { bookId: book.id, title: "Meta Page" });
  await savePage(km, { pageId: page.id, title: "Meta Page", content: doc("hi"), editorMode: "WYSIWYG", submit: false });
  return { shelf, book, page };
}

describe("tags", () => {
  it("sets, reuses case-insensitively, audits, and skips no-op saves", async () => {
    const { page, book } = await setup();
    await setTags(agent, {
      entity: { type: "PAGE", id: page.id },
      tags: [
        { name: "system", value: "CompuWeigh" },
        { name: "System", value: "compuweigh" }, // duplicate of the first
        { name: "site", value: "Celina" },
      ],
    });
    await setTags(agent, { entity: { type: "BOOK", id: book.id }, tags: [{ name: "SITE", value: "celina" }] });
    expect(await db.tag.count()).toBe(2);
    expect(await db.tagging.count({ where: { pageId: page.id } })).toBe(2);
    expect(await db.auditEvent.count({ where: { action: "tags.set" } })).toBe(2);
    await setTags(agent, {
      entity: { type: "PAGE", id: page.id },
      tags: [
        { name: "site", value: "Celina" },
        { name: "system", value: "CompuWeigh" },
      ],
    });
    expect(await db.auditEvent.count({ where: { action: "tags.set" } })).toBe(2);
  });

  it("browser and suggestions only show tags on things the actor can see", async () => {
    const { page, book } = await setup();
    await setTags(agent, { entity: { type: "PAGE", id: page.id }, tags: [{ name: "system", value: "Plex" }] });
    await setTags(agent, { entity: { type: "BOOK", id: book.id }, tags: [{ name: "system", value: "Plex" }] });
    expect(await tagIndex(agent)).toEqual([{ name: "system", total: 2, values: [{ value: "Plex", count: 2 }] }]);
    expect((await itemsWithTag(agent, "SYSTEM", "plex")).map((i) => i.type)).toEqual(["BOOK", "PAGE"]);
    expect(await tagSuggestions(agent, "sy")).toEqual(["system"]);
    expect(await tagSuggestions(agent, "p", "system")).toEqual(["Plex"]);
    // Requesters can't see the Network shelf, so they see none of it.
    expect(await tagIndex(requester)).toEqual([]);
    expect(await itemsWithTag(requester, "system")).toEqual([]);
    expect(await tagSuggestions(requester, "")).toEqual([]);
  });

  it("needs update permission (shelves: manageShelves)", async () => {
    const { page, shelf } = await setup();
    await expect(
      setTags(requester, { entity: { type: "PAGE", id: page.id }, tags: [{ name: "x", value: "" }] }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      setTags(agent, { entity: { type: "SHELF", id: shelf.id }, tags: [{ name: "x", value: "" }] }),
    ).rejects.toMatchObject({ status: 403 });
    await setTags(km, { entity: { type: "SHELF", id: shelf.id }, tags: [{ name: "x", value: "" }] });
  });
});

describe("owner, review date and Sensitive", () => {
  it("owners must be active IT staff; candidates are searchable", async () => {
    const { page } = await setup();
    const staff = await db.user.create({ data: { name: "Alex Tech", email: "alex@example.com", roles: ["AGENT"] } });
    const employee = await db.user.create({ data: { name: "Alex Employee", email: "ae@example.com", roles: [] } });
    expect((await ownerCandidates(agent, page.id, "alex")).map((u) => u.name)).toEqual(["Alex Tech"]);
    await expect(setPageMeta(agent, { pageId: page.id, ownerId: employee.id })).rejects.toMatchObject({
      status: 400,
    });
    await setPageMeta(agent, { pageId: page.id, ownerId: staff.id, reviewDueAt: new Date("2027-01-15") });
    const p = await db.page.findUniqueOrThrow({ where: { id: page.id } });
    expect(p.ownerId).toBe(staff.id);
    expect(p.reviewDueAt?.toISOString().slice(0, 10)).toBe("2027-01-15");
    expect(await db.auditEvent.count({ where: { action: "page.meta.update" } })).toBe(1);
  });

  it("anyone who can edit can mark Sensitive; only KM/Admin can clear it", async () => {
    const { page } = await setup();
    await expect(setPageMeta(requester, { pageId: page.id, isSensitive: true })).rejects.toMatchObject({
      status: 404,
    });
    await setPageMeta(agent, { pageId: page.id, isSensitive: true });
    expect((await db.page.findUniqueOrThrow({ where: { id: page.id } })).isSensitive).toBe(true);
    expect(await db.auditEvent.count({ where: { action: "page.sensitive.mark" } })).toBe(1);
    await expect(setPageMeta(agent, { pageId: page.id, isSensitive: false })).rejects.toMatchObject({
      status: 403,
    });
    await setPageMeta(km, { pageId: page.id, isSensitive: false });
    await setPageMeta(agent, { pageId: page.id, isSensitive: true });
    await setPageMeta(admin, { pageId: page.id, isSensitive: false });
    expect(await db.auditEvent.count({ where: { action: "page.sensitive.clear" } })).toBe(2);
  });

  it("views of Sensitive pages are audited", async () => {
    const { page } = await setup();
    await recordSensitiveView(agent, page.id, page.title);
    const e = await db.auditEvent.findFirstOrThrow({ where: { action: "page.view_sensitive" } });
    expect(e.entityId).toBe(page.id);
  });

  it("saves tags and details together: a failure rolls back both", async () => {
    const { page } = await setup();
    await expect(
      savePageDetails(agent, {
        pageId: page.id,
        tags: [{ name: "system", value: "Plex" }],
        isSensitive: true,
        ownerId: "00000000-0000-7000-8000-000000000000", // not a user
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(await db.tagging.count()).toBe(0);
    expect((await db.page.findUniqueOrThrow({ where: { id: page.id } })).isSensitive).toBe(false);
  });
});

describe("feedback", () => {
  it("one vote per person (changing it updates); the report ranks unhelpful pages first", async () => {
    const { page, book } = await setup();
    const other = await createPage(agent, { bookId: book.id, title: "Other" });
    await savePage(km, { pageId: other.id, title: "Other", content: doc("x"), editorMode: "WYSIWYG", submit: false });
    await submitFeedback(agent, { pageId: page.id, helpful: true });
    await submitFeedback(agent, { pageId: page.id, helpful: false, comment: "Missing the VLAN step" });
    await submitFeedback(agent, { pageId: other.id, helpful: true });
    expect(await db.pageFeedback.count()).toBe(2);
    const report = await feedbackReport(km);
    expect(report.map((r) => [r.page.title, r.helpful, r.notHelpful])).toEqual([
      ["Meta Page", 0, 1],
      ["Other", 1, 0],
    ]);
    expect(report[0]!.comments[0]!.comment).toBe("Missing the VLAN step");
    await expect(feedbackReport(agent)).rejects.toMatchObject({ status: 403 });
    await expect(submitFeedback(requester, { pageId: page.id, helpful: true })).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("stale report", () => {
  it("lists overdue and due-soon pages (undated on request), hiding pages the actor can't see", async () => {
    const { page, book } = await setup();
    const soon = await createPage(agent, { bookId: book.id, title: "Soon" });
    const later = await createPage(agent, { bookId: book.id, title: "Later" });
    const undated = await createPage(agent, { bookId: book.id, title: "Undated" });
    for (const p of [soon, later, undated])
      await savePage(km, { pageId: p.id, title: p.title, content: doc("x"), editorMode: "WYSIWYG", submit: false });
    const day = 86400_000;
    await db.page.update({ where: { id: page.id }, data: { reviewDueAt: new Date(Date.now() - 3 * day) } });
    await db.page.update({ where: { id: soon.id }, data: { reviewDueAt: new Date(Date.now() + 10 * day) } });
    await db.page.update({ where: { id: later.id }, data: { reviewDueAt: new Date(Date.now() + 90 * day) } });
    await db.page.update({ where: { id: undated.id }, data: { reviewDueAt: null } });
    expect((await staleReport(agent)).map((r) => [r.title, r.status])).toEqual([
      ["Meta Page", "overdue"],
      ["Soon", "due-soon"],
    ]);
    expect((await staleReport(agent, { includeUndated: true })).map((r) => r.status)).toEqual([
      "no-date",
      "overdue",
      "due-soon",
    ]);
    await setOverrides(km, {
      entity: { type: "PAGE", id: page.id },
      grants: [
        { principalType: "ROLE", role: "KNOWLEDGE_MANAGER", view: true, create: true, update: true, delete: true },
      ],
    });
    expect((await staleReport(agent)).map((r) => r.title)).toEqual(["Soon"]);
    await expect(staleReport(requester)).rejects.toMatchObject({ status: 403 });
  });
});
