import "server-only";
import { queueIndexPage } from "@/features/ai/indexing";
import type { z } from "zod";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan } from "@/server/authz";
import { recomputeResolvedPermissions } from "@/server/authz/resolved-permissions";
import { db, type Tx } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import type { RestoreEntityInput } from "../schemas";

export const RECYCLE_DAYS = 30;

/** Everything in the recycle bin (Admin). Children deleted together with a parent are grouped under it. */
export async function listDeleted(actor: Actor) {
  assertCan(actor, "admin.recycleBin");
  const [shelves, books, chapters, pages] = await Promise.all([
    db.shelf.findMany({ where: { deletedAt: { not: null } }, orderBy: { deletedAt: "desc" } }),
    db.book.findMany({ where: { deletedAt: { not: null } }, orderBy: { deletedAt: "desc" } }),
    db.chapter.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      include: { book: { select: { name: true, deletedAt: true } } },
    }),
    db.page.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      include: {
        book: { select: { name: true, deletedAt: true } },
        chapter: { select: { name: true, deletedAt: true } },
      },
    }),
  ]);
  const sameTime = (a: Date | null, b: Date | null) => !!a && !!b && a.getTime() === b.getTime();
  const userIds = [
    ...new Set([...shelves, ...books, ...chapters, ...pages].map((x) => x.deletedById).filter(Boolean)),
  ] as string[];
  const users = new Map(
    (await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [
      u.id,
      u.name,
    ]),
  );
  const row = (
    type: string,
    id: string,
    name: string,
    deletedAt: Date | null,
    deletedById: string | null,
    context?: string,
  ) => ({
    type,
    id,
    name,
    deletedAt: deletedAt!,
    deletedBy: deletedById ? (users.get(deletedById) ?? "?") : "?",
    context,
    purgeAt: new Date(deletedAt!.getTime() + RECYCLE_DAYS * 86400_000),
  });
  return [
    ...shelves.map((s) => row("SHELF", s.id, s.name, s.deletedAt, s.deletedById)),
    ...books.map((b) => row("BOOK", b.id, b.name, b.deletedAt, b.deletedById)),
    // chapters/pages deleted as part of their book (same timestamp) are restored with it
    ...chapters
      .filter((c) => !sameTime(c.deletedAt, c.book.deletedAt))
      .map((c) => row("CHAPTER", c.id, c.name, c.deletedAt, c.deletedById, c.book.name)),
    ...pages
      .filter((p) => !sameTime(p.deletedAt, p.book.deletedAt) && !sameTime(p.deletedAt, p.chapter?.deletedAt ?? null))
      .map((p) =>
        row(
          "PAGE",
          p.id,
          p.title,
          p.deletedAt,
          p.deletedById,
          p.chapter ? `${p.book.name} › ${p.chapter.name}` : p.book.name,
        ),
      ),
  ].sort((a, b) => b.deletedAt.getTime() - a.deletedAt.getTime());
}

const live = { deletedAt: null, deletedById: null };

async function restoreBookChain(tx: Tx, bookId: string) {
  await tx.book.updateMany({ where: { id: bookId, deletedAt: { not: null } }, data: live });
}

/** Restores an item, everything deleted together with it, and (if needed) its parents. */
export async function restoreEntity(actor: Actor, input: z.output<typeof RestoreEntityInput>) {
  assertCan(actor, "admin.recycleBin");
  return mutate(actor, async (tx) => {
    let name = "";
    if (input.type === "SHELF") {
      const s = await tx.shelf.findFirst({ where: { id: input.id, deletedAt: { not: null } } });
      if (!s) throw new NotFoundError();
      await tx.shelf.update({ where: { id: s.id }, data: live });
      name = s.name;
    } else if (input.type === "BOOK") {
      const b = await tx.book.findFirst({ where: { id: input.id, deletedAt: { not: null } } });
      if (!b) throw new NotFoundError();
      await tx.chapter.updateMany({ where: { bookId: b.id, deletedAt: b.deletedAt }, data: live });
      await tx.page.updateMany({ where: { bookId: b.id, deletedAt: b.deletedAt }, data: live });
      await tx.book.update({ where: { id: b.id }, data: live });
      queueIndexPage(
        (await tx.page.findMany({ where: { bookId: b.id }, select: { id: true } })).map((x) => x.id),
        0,
      );
      name = b.name;
    } else if (input.type === "CHAPTER") {
      const c = await tx.chapter.findFirst({ where: { id: input.id, deletedAt: { not: null } } });
      if (!c) throw new NotFoundError();
      await tx.page.updateMany({ where: { chapterId: c.id, deletedAt: c.deletedAt }, data: live });
      await tx.chapter.update({ where: { id: c.id }, data: live });
      await restoreBookChain(tx, c.bookId);
      queueIndexPage(
        (await tx.page.findMany({ where: { chapterId: c.id }, select: { id: true } })).map((x) => x.id),
        0,
      );
      name = c.name;
    } else {
      const p = await tx.page.findFirst({ where: { id: input.id, deletedAt: { not: null } } });
      if (!p) throw new NotFoundError();
      await tx.page.update({ where: { id: p.id }, data: live });
      if (p.chapterId)
        await tx.chapter.updateMany({ where: { id: p.chapterId, deletedAt: { not: null } }, data: live });
      await restoreBookChain(tx, p.bookId);
      queueIndexPage(p.id, 0);
      name = p.title;
    }
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: `${input.type.toLowerCase()}.restore`,
      entityType: input.type.toLowerCase(),
      entityId: input.id,
      summary: name,
    });
  });
}
