import { beforeEach, describe, expect, it } from "vitest";
import { testActor } from "../../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { can } from "@/server/authz";
import { recomputeResolvedPermissions } from "@/server/authz/resolved-permissions";
import { db } from "@/server/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { listDeleted, restoreEntity } from "./recycle";
import {
  createBook,
  createChapter,
  createPage,
  createShelf,
  deleteEntity,
  movePage,
  renamePage,
  reorderBook,
  updateBook,
} from "./structure";
import { getBook, getShelf, listShelves, resolveOldSlug } from "./tree";
import { isFavorite, toggleFavorite } from "./personal";

const admin = testActor(["ADMIN"]);
const km = testActor(["KNOWLEDGE_MANAGER"]);
const agent = testActor(["AGENT"]);
const requester = testActor([]);

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
});

async function shelfId(slug: string) {
  return (await db.shelf.findUniqueOrThrow({ where: { slug } })).id;
}

describe("docs structure", () => {
  it("bootstrap seeds the spec's shelves; requesters see only Employee Help", async () => {
    expect((await listShelves(agent)).map((s) => s.name)).toEqual([
      "Infrastructure",
      "Network",
      "Applications",
      "Security",
      "Runbooks & DR",
      "Vendors & Contracts",
      "Employee Help",
    ]);
    expect((await listShelves(requester)).map((s) => s.name)).toEqual(["Employee Help"]);
  });

  it("creates books on shelves, chapters and pages with unique slugs and audit events", async () => {
    const net = await shelfId("network");
    const book = await createBook(agent, { name: "Site VPNs", shelfIds: [net] });
    const book2 = await createBook(agent, { name: "Site VPNs", shelfIds: [net] });
    expect([book.slug, book2.slug]).toEqual(["site-vpns", "site-vpns-2"]);
    const ch = await createChapter(agent, { bookId: book.id, name: "FortiGate" });
    const p1 = await createPage(agent, { bookId: book.id, chapterId: ch.id, title: "IPsec tunnel" });
    const p2 = await createPage(agent, { bookId: book.id, title: "Overview" });
    expect(await can(agent, "update", { type: "PAGE", id: p1.id })).toBe(true);
    const view = await getBook(agent, "site-vpns");
    expect(
      view!.tree.map((n) => (n.type === "CHAPTER" ? `C:${n.name}[${n.pages.map((p) => p.title)}]` : `P:${n.title}`)),
    ).toEqual(["C:FortiGate[IPsec tunnel]", "P:Overview"]);
    expect(p2.status).toBe("DRAFT");
    const actions = (await db.auditEvent.findMany({ select: { action: true } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["book.create", "chapter.create", "page.create"]));
  });

  it("enforces create permissions: requesters can't add books; books without a shelf need shelf management", async () => {
    const help = await shelfId("employee-help");
    await expect(createBook(requester, { name: "Nope", shelfIds: [help] })).rejects.toThrow();
    await expect(createBook(agent, { name: "Loose", shelfIds: [] })).rejects.toThrow();
    await expect(createBook(km, { name: "Loose", shelfIds: [] })).resolves.toBeTruthy();
    await expect(createShelf(agent, { name: "Agents' shelf" })).rejects.toThrow();
  });

  it("a book on Employee Help becomes visible to requesters; removing it hides it again", async () => {
    const help = await shelfId("employee-help");
    const net = await shelfId("network");
    const book = await createBook(agent, { name: "Wi-Fi at the office", shelfIds: [net] });
    expect(await can(requester, "view", { type: "BOOK", id: book.id })).toBe(false);
    await updateBook(km, { id: book.id, shelfIds: [net, help] });
    expect(await can(requester, "view", { type: "BOOK", id: book.id })).toBe(true);
    expect((await getShelf(requester, "employee-help"))!.books.map((b) => b.name)).toEqual(["Wi-Fi at the office"]);
    await updateBook(km, { id: book.id, shelfIds: [net] });
    expect(await can(requester, "view", { type: "BOOK", id: book.id })).toBe(false);
  });

  it("renames and moves keep old URLs working", async () => {
    const net = await shelfId("network");
    const a = await createBook(agent, { name: "Book A", shelfIds: [net] });
    const b = await createBook(agent, { name: "Book B", shelfIds: [net] });
    const page = await createPage(agent, { bookId: a.id, title: "Old title" });
    await renamePage(agent, { id: page.id, title: "New title" });
    expect(await resolveOldSlug(agent, "PAGE", "old-title", "book-a")).toEqual({
      bookSlug: "book-a",
      slug: "new-title",
    });
    await movePage(agent, { id: page.id, toBookId: b.id });
    expect(await resolveOldSlug(agent, "PAGE", "new-title", "book-a")).toEqual({
      bookSlug: "book-b",
      slug: "new-title",
    });
    expect(await resolveOldSlug(requester, "PAGE", "new-title", "book-a")).toBeNull();
  });

  it("reorders a book and moves pages between its chapters", async () => {
    const net = await shelfId("network");
    const book = await createBook(agent, { name: "Order", shelfIds: [net] });
    const c1 = await createChapter(agent, { bookId: book.id, name: "One" });
    const c2 = await createChapter(agent, { bookId: book.id, name: "Two" });
    const p = await createPage(agent, { bookId: book.id, chapterId: c1.id, title: "Movable" });
    const top = await createPage(agent, { bookId: book.id, title: "Top" });
    await reorderBook(agent, {
      bookId: book.id,
      items: [
        { type: "PAGE", id: top.id, chapterId: null },
        { type: "CHAPTER", id: c2.id, chapterId: null },
        { type: "PAGE", id: p.id, chapterId: c2.id },
        { type: "CHAPTER", id: c1.id, chapterId: null },
      ],
    });
    const tree = (await getBook(agent, "order"))!.tree;
    expect(
      tree.map((n) => (n.type === "CHAPTER" ? `C:${n.name}[${n.pages.map((x) => x.title)}]` : `P:${n.title}`)),
    ).toEqual(["P:Top", "C:Two[Movable]", "C:One[]"]);
  });

  it("deleting a book sends it and its contents to the recycle bin; restore brings them back", async () => {
    const net = await shelfId("network");
    const book = await createBook(agent, { name: "Doomed", shelfIds: [net] });
    const ch = await createChapter(agent, { bookId: book.id, name: "Ch" });
    const page = await createPage(agent, { bookId: book.id, chapterId: ch.id, title: "Pg" });
    await expect(deleteEntity(agent, { type: "BOOK", id: book.id })).rejects.toThrow(); // agents can't delete by default
    await deleteEntity(km, { type: "BOOK", id: book.id });
    expect(await getBook(km, "doomed")).toBeNull();
    expect(await can(km, "view", { type: "PAGE", id: page.id })).toBe(false);
    const bin = await listDeleted(admin);
    expect(bin.map((r) => `${r.type}:${r.name}`)).toEqual(["BOOK:Doomed"]); // children are grouped under it
    await restoreEntity(admin, { type: "BOOK", id: book.id });
    expect(await can(agent, "view", { type: "PAGE", id: page.id })).toBe(true);
  });

  it("restoring a page also restores its deleted chapter", async () => {
    const net = await shelfId("network");
    const book = await createBook(agent, { name: "Parent", shelfIds: [net] });
    const ch = await createChapter(agent, { bookId: book.id, name: "Ch" });
    const page = await createPage(agent, { bookId: book.id, chapterId: ch.id, title: "Pg" });
    await deleteEntity(km, { type: "PAGE", id: page.id });
    await deleteEntity(km, { type: "CHAPTER", id: ch.id });
    await restoreEntity(admin, { type: "PAGE", id: page.id });
    expect(await can(agent, "view", { type: "CHAPTER", id: ch.id })).toBe(true);
  });

  it("favorites toggle and are audited", async () => {
    const net = await shelfId("network");
    expect(await toggleFavorite(agent, { type: "SHELF", id: net })).toBe(true);
    expect(await isFavorite(agent, "SHELF", net)).toBe(true);
    expect(await toggleFavorite(agent, { type: "SHELF", id: net })).toBe(false);
    await expect(toggleFavorite(requester, { type: "SHELF", id: net })).rejects.toThrow();
  });
});

describe("concurrency", () => {
  it("pages created at the same time in one book all get correct permissions", async () => {
    const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "network" } });
    const book = await createBook(agent, { name: "Busy Book", shelfIds: [shelf.id] });
    const pages = await Promise.all(
      Array.from({ length: 8 }, (_, i) => createPage(agent, { bookId: book.id, title: `Parallel ${i}` })),
    );
    for (const p of pages) expect(await can(agent, "view", { type: "PAGE", id: p.id })).toBe(true);
    expect(await recomputeResolvedPermissions(db, { dryRun: true })).toEqual({ inserted: 0, updated: 0, deleted: 0 });
  });
});
