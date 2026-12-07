import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../tests/db";
import { bootstrap } from "../bootstrap";
import { SYSTEM_USERS } from "@/server/actor";
import { recomputeResolvedPermissions } from "@/server/authz/resolved-permissions";
import { db } from "@/server/db";
import { GUIDE_PAGES, GUIDES_BOOK, seedGuidesOnce } from "./guides";

/**
 * The "Using IT Hub" guides, added by every deploy's bootstrap. An update failed on a server whose
 * Employee Help shelf was in the recycle bin: the guides are optional, so they wait for the shelf.
 */
const guidesBooks = () => db.book.findMany({ where: { name: GUIDES_BOOK.name, deletedAt: null } });
const marked = async () => !!(await db.systemState.findUnique({ where: { key: "bootstrap.guides" } }));
const employeeHelp = () => db.shelf.findUniqueOrThrow({ where: { slug: "employee-help" } });

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
});

describe("seedGuidesOnce", () => {
  it("adds the guides to Employee Help once", async () => {
    expect(await seedGuidesOnce()).toBe(true);
    const [book] = await guidesBooks();
    expect(await db.page.count({ where: { bookId: book!.id } })).toBe(GUIDE_PAGES.length);
    expect(await db.shelfBook.count({ where: { bookId: book!.id, shelfId: (await employeeHelp()).id } })).toBe(1);
    expect(await seedGuidesOnce()).toBe(false);
    expect(await guidesBooks()).toHaveLength(1);
  });

  it("waits while Employee Help is in the recycle bin, and adds them once it's restored", async () => {
    const shelf = await employeeHelp();
    await db.shelf.update({
      where: { id: shelf.id },
      data: { deletedAt: new Date(), deletedById: SYSTEM_USERS.system.id },
    });
    await recomputeResolvedPermissions(db);

    await expect(seedGuidesOnce()).resolves.toBe(false);
    expect(await guidesBooks()).toEqual([]);
    expect(await marked()).toBe(false);

    await db.shelf.update({ where: { id: shelf.id }, data: { deletedAt: null, deletedById: null } });
    await recomputeResolvedPermissions(db);
    expect(await seedGuidesOnce()).toBe(true);
    expect(await guidesBooks()).toHaveLength(1);
  });

  it("leaves them out, without failing, when Admins can't add books to Employee Help", async () => {
    const shelf = await employeeHelp();
    await db.permissionOverride.deleteMany({ where: { shelfId: shelf.id, role: "ADMIN" } });
    await recomputeResolvedPermissions(db);

    await expect(seedGuidesOnce()).resolves.toBe(false);
    expect(await guidesBooks()).toEqual([]);
    expect(await marked()).toBe(false);
  });

  it("adds guides written since to an install that has the others, once", async () => {
    await seedGuidesOnce();
    const [book] = await guidesBooks();
    // As an install from before Phase 4: its pages, without the new ones, and no marker for them.
    const later = GUIDE_PAGES.filter((g) => g.set);
    expect(later.map((g) => g.title)).toEqual(["IT Hub in Microsoft Teams", "Problems and changes (for IT)"]);
    await db.page.updateMany({
      where: { bookId: book!.id, title: { in: later.map((g) => g.title) } },
      data: { deletedAt: new Date(), deletedById: SYSTEM_USERS.system.id },
    });
    await db.systemState.delete({ where: { key: "bootstrap.guides.phase4" } });
    // A Knowledge Manager already wrote a page with one of the titles: it's left alone.
    await db.page.create({
      data: {
        bookId: book!.id,
        title: "IT Hub in Microsoft Teams",
        slug: "our-own-teams-guide",
        createdById: SYSTEM_USERS.system.id,
        updatedById: SYSTEM_USERS.system.id,
      },
    });

    expect(await seedGuidesOnce()).toBe(true);
    const live = { bookId: book!.id, deletedAt: null };
    const titles = (await db.page.findMany({ where: live, select: { title: true } })).map((x) => x.title);
    expect(titles.sort()).toEqual(GUIDE_PAGES.map((g) => g.title).sort());
    expect(await seedGuidesOnce()).toBe(false);
    expect(await db.page.count({ where: live })).toBe(GUIDE_PAGES.length);
  });

  it("doesn't bring the guides book back for the new guides once it's deleted for good", async () => {
    await seedGuidesOnce();
    const [book] = await guidesBooks();
    await db.systemState.delete({ where: { key: "bootstrap.guides.phase4" } });
    // The marker points at a book that's no longer there (emptied from the recycle bin).
    await db.systemState.update({
      where: { key: "bootstrap.guides" },
      data: { value: { bookId: "0190a000-0000-7000-8000-000000000000" } },
    });
    expect(await seedGuidesOnce()).toBe(false);
    expect(await guidesBooks()).toHaveLength(1); // the old one, untouched
    expect(await db.page.count({ where: { bookId: book!.id, deletedAt: null } })).toBe(GUIDE_PAGES.length);
    expect(await db.systemState.findUnique({ where: { key: "bootstrap.guides.phase4" } })).not.toBeNull();
  });

  it("keeps the book a run that stopped part-way left, instead of adding a second", async () => {
    await db.book.create({
      data: {
        name: GUIDES_BOOK.name,
        slug: "using-it-hub",
        createdById: SYSTEM_USERS.system.id,
        updatedById: SYSTEM_USERS.system.id,
      },
    });
    expect(await seedGuidesOnce()).toBe(false);
    expect(await guidesBooks()).toHaveLength(1);
    expect(await marked()).toBe(true);
  });
});
