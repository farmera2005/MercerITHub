import "server-only";
import type { z } from "zod";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCanOn, visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import type { ToggleFavoriteInput } from "../schemas";

const FK = { SHELF: "shelfId", BOOK: "bookId", CHAPTER: "chapterId", PAGE: "pageId" } as const;

/** Adds or removes a favorite. Returns the new state. */
export async function toggleFavorite(actor: Actor, input: z.output<typeof ToggleFavoriteInput>): Promise<boolean> {
  return mutate(actor, async (tx) => {
    await assertCanOn(actor, "view", input, tx);
    const where = { userId: actor.userId, [FK[input.type]]: input.id };
    const existing = await tx.favorite.findFirst({ where });
    if (existing) await tx.favorite.delete({ where: { id: existing.id } });
    else await tx.favorite.create({ data: where });
    await audit(tx, {
      action: existing ? "favorite.remove" : "favorite.add",
      entityType: input.type.toLowerCase(),
      entityId: input.id,
    });
    return !existing;
  });
}

export async function isFavorite(actor: Actor, type: keyof typeof FK, id: string): Promise<boolean> {
  return (await db.favorite.count({ where: { userId: actor.userId, [FK[type]]: id } })) > 0;
}

export async function listFavorites(actor: Actor) {
  const favs = await db.favorite.findMany({
    where: { userId: actor.userId },
    orderBy: { createdAt: "desc" },
    include: {
      shelf: { select: { id: true, name: true, slug: true, deletedAt: true } },
      book: { select: { id: true, name: true, slug: true, deletedAt: true } },
      chapter: { select: { id: true, name: true, slug: true, deletedAt: true, book: { select: { slug: true } } } },
      page: { select: { id: true, title: true, slug: true, deletedAt: true, book: { select: { slug: true } } } },
    },
  });
  const [s, b, c, p] = await Promise.all(
    (["SHELF", "BOOK", "CHAPTER", "PAGE"] as const).map((t) => visibleIds(actor, t)),
  );
  return favs.filter(
    (f) =>
      (f.shelf && !f.shelf.deletedAt && s!.has(f.shelf.id)) ||
      (f.book && !f.book.deletedAt && b!.has(f.book.id)) ||
      (f.chapter && !f.chapter.deletedAt && c!.has(f.chapter.id)) ||
      (f.page && !f.page.deletedAt && p!.has(f.page.id)),
  );
}

/**
 * Records a page view for "recently viewed". Telemetry, not a content change, so it's
 * written directly (no audit event); views of Sensitive pages are audited separately.
 */
export async function recordPageView(actor: Actor, pageId: string): Promise<void> {
  if (actor.kind !== "user") return;
  await db.pageView.upsert({
    where: { userId_pageId: { userId: actor.userId, pageId } },
    create: { userId: actor.userId, pageId },
    update: { viewCount: { increment: 1 }, lastViewedAt: new Date() },
  });
}

export async function recentlyViewed(actor: Actor, take = 10) {
  const ids = await visibleIds(actor, "PAGE");
  const views = await db.pageView.findMany({
    where: { userId: actor.userId, page: { deletedAt: null } },
    orderBy: { lastViewedAt: "desc" },
    take: take * 2,
    include: { page: { select: { id: true, title: true, slug: true, book: { select: { slug: true, name: true } } } } },
  });
  return views.filter((v) => ids.has(v.pageId)).slice(0, take);
}
