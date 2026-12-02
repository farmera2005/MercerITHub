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
