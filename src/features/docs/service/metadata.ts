import "server-only";
import { queueIndexPage, removePageChunks } from "@/features/ai/indexing";
import type { z } from "zod";
import type { EntityType } from "@/generated/prisma/enums";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan, assertCanOn, can, rolesWith, visibleIds } from "@/server/authz";
import { db, type Tx } from "@/server/db";
import { BadRequestError, ForbiddenError, NotFoundError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import { getSetting } from "@/server/settings";
import { businessToday, isoDay } from "@/lib/format";
import { bookUrl, chapterUrl, pageUrl, shelfUrl } from "../urls";
import type { FeedbackInput, PageMetaInput, SetTagsInput, TagInput } from "../schemas";

// ── tags (name/value, e.g. system: CompuWeigh, site: Celina)

const TAG_FK: Record<EntityType, "shelfId" | "bookId" | "chapterId" | "pageId"> = {
  SHELF: "shelfId",
  BOOK: "bookId",
  CHAPTER: "chapterId",
  PAGE: "pageId",
};

export async function applyTags(
  tx: Tx,
  actor: Actor,
  ref: { type: EntityType; id: string },
  tags: z.output<typeof TagInput>[],
) {
  if (ref.type === "SHELF") assertCan(actor, "docs.manageShelves");
  else await assertCanOn(actor, "update", ref, tx);
  const fk = TAG_FK[ref.type];
  const before = await tx.tagging.findMany({ where: { [fk]: ref.id }, include: { tag: true } });
  const keyOf = (t: { name: string; value: string }) => `${t.name.toLowerCase()}=${t.value.toLowerCase()}`;
  const unique = new Map<string, { name: string; value: string }>();
  for (const t of tags) if (!unique.has(keyOf(t))) unique.set(keyOf(t), t);
  const label = (t: { name: string; value: string }) => (t.value ? `${t.name}: ${t.value}` : t.name);
  const beforeLabels = before.map((b) => label(b.tag)).sort();
  const afterLabels = [...unique.values()].map(label).sort();
  const same = (a: string[], b: string[]) =>
    a.map((x) => x.toLowerCase()).join("\n") === b.map((x) => x.toLowerCase()).join("\n");
  if (same(beforeLabels, afterLabels)) {
    unchanged();
    return false;
  }
  await tx.tagging.deleteMany({ where: { [fk]: ref.id } });
  if (ref.type === "PAGE") queueIndexPage(ref.id); // a page's tags are part of its chunks' place
  for (const t of unique.values()) {
    // Tags are matched case-insensitively, so "Site: celina" reuses "site: Celina".
    const existing = await tx.tag.findFirst({
      where: { name: { equals: t.name, mode: "insensitive" }, value: { equals: t.value, mode: "insensitive" } },
    });
    const tag = existing ?? (await tx.tag.create({ data: { name: t.name, value: t.value } }));
    await tx.tagging.create({ data: { tagId: tag.id, [fk]: ref.id } });
  }
  await audit(tx, {
    action: "tags.set",
    entityType: ref.type.toLowerCase(),
    entityId: ref.id,
    before: beforeLabels,
    after: afterLabels,
  });
  return true;
}

export async function setTags(actor: Actor, input: z.output<typeof SetTagsInput>) {
  return mutate(actor, (tx) => applyTags(tx, actor, input.entity, input.tags));
}

export async function getTags(type: EntityType, id: string) {
  const rows = await db.tagging.findMany({
    where: { [TAG_FK[type]]: id },
    include: { tag: true },
    orderBy: { tag: { name: "asc" } },
  });
  return rows.map((r) => ({ name: r.tag.name, value: r.tag.value }));
}

/**
 * Autocomplete: tag names, or the values used with a name. Only tags on things the actor can
 * see are suggested, so tag names don't leak restricted content.
 */
export async function tagSuggestions(actor: Actor, q: string, name?: string): Promise<string[]> {
  const index = await tagIndex(actor);
  const prefix = q.trim().toLowerCase();
  if (name) {
    const entry = index.find((e) => e.name.toLowerCase() === name.trim().toLowerCase());
    return (entry?.values ?? [])
      .map((v) => v.value)
      .filter((v) => v && v.toLowerCase().startsWith(prefix))
      .slice(0, 20);
  }
  return index
    .filter((e) => e.name.toLowerCase().startsWith(prefix))
    .sort((a, b) => b.total - a.total)
    .map((e) => e.name)
    .slice(0, 20);
}

/** Tag browser: names (with visible usage counts) → values → tagged items. */
export async function tagIndex(actor: Actor) {
  const [s, b, c, p] = await Promise.all(
    (["SHELF", "BOOK", "CHAPTER", "PAGE"] as const).map((t) => visibleIds(actor, t)),
  );
  const rows = await db.tagging.findMany({ include: { tag: true } });
  const counts = new Map<string, { name: string; values: Map<string, number> }>();
  for (const r of rows) {
    const visible =
      (r.shelfId && s!.has(r.shelfId)) ||
      (r.bookId && b!.has(r.bookId)) ||
      (r.chapterId && c!.has(r.chapterId)) ||
      (r.pageId && p!.has(r.pageId));
    if (!visible) continue;
    const key = r.tag.name.toLowerCase();
    const entry = counts.get(key) ?? { name: r.tag.name, values: new Map() };
    entry.values.set(r.tag.value, (entry.values.get(r.tag.value) ?? 0) + 1);
    counts.set(key, entry);
  }
  return [...counts.values()]
    .map((e) => ({
      name: e.name,
      total: [...e.values.values()].reduce((a, n) => a + n, 0),
      values: [...e.values.entries()]
        .map(([value, n]) => ({ value, count: n }))
        .sort((x, y) => x.value.localeCompare(y.value)),
    }))
    .sort((x, y) => x.name.localeCompare(y.name));
}

export async function itemsWithTag(actor: Actor, name: string, value?: string) {
  const [s, b, c, p] = await Promise.all(
    (["SHELF", "BOOK", "CHAPTER", "PAGE"] as const).map((t) => visibleIds(actor, t)),
  );
  const rows = await db.tagging.findMany({
    where: {
      tag: {
        name: { equals: name, mode: "insensitive" },
        ...(value !== undefined ? { value: { equals: value, mode: "insensitive" } } : {}),
      },
    },
    include: {
      tag: true,
      shelf: { select: { id: true, name: true, slug: true, deletedAt: true } },
      book: { select: { id: true, name: true, slug: true, deletedAt: true } },
      chapter: {
        select: { id: true, name: true, slug: true, deletedAt: true, book: { select: { slug: true, name: true } } },
      },
      page: {
        select: { id: true, title: true, slug: true, deletedAt: true, book: { select: { slug: true, name: true } } },
      },
    },
  });
  const items: Array<{ type: EntityType; id: string; name: string; url: string; context?: string; tagValue: string }> =
    [];
  for (const r of rows) {
    const v = r.tag.value;
    if (r.shelf && !r.shelf.deletedAt && s!.has(r.shelf.id))
      items.push({ type: "SHELF", id: r.shelf.id, name: r.shelf.name, url: shelfUrl(r.shelf.slug), tagValue: v });
    if (r.book && !r.book.deletedAt && b!.has(r.book.id))
      items.push({ type: "BOOK", id: r.book.id, name: r.book.name, url: bookUrl(r.book.slug), tagValue: v });
    if (r.chapter && !r.chapter.deletedAt && c!.has(r.chapter.id))
      items.push({
        type: "CHAPTER",
        id: r.chapter.id,
        name: r.chapter.name,
        url: chapterUrl(r.chapter.book.slug, r.chapter.slug),
        context: r.chapter.book.name,
        tagValue: v,
      });
    if (r.page && !r.page.deletedAt && p!.has(r.page.id))
      items.push({
        type: "PAGE",
        id: r.page.id,
        name: r.page.title,
        url: pageUrl(r.page.book.slug, r.page.slug),
        context: r.page.book.name,
        tagValue: v,
      });
  }
  const order = { SHELF: 0, BOOK: 1, CHAPTER: 2, PAGE: 3 };
  return items.sort((x, y) => order[x.type] - order[y.type] || x.name.localeCompare(y.name));
}

// ── owner, review date, Sensitive

async function applyPageMeta(tx: Tx, actor: Actor, input: z.output<typeof PageMetaInput>) {
  await assertCanOn(actor, "update", { type: "PAGE", id: input.pageId }, tx);
  const before = await tx.page.findFirst({ where: { id: input.pageId, deletedAt: null } });
  if (!before) throw new NotFoundError();
  const data: { ownerId?: string | null; reviewDueAt?: Date | null; isSensitive?: boolean } = {};
  if (input.ownerId !== undefined && input.ownerId !== before.ownerId) {
    if (input.ownerId) {
      const owner = await tx.user.findFirst({
        where: {
          id: input.ownerId,
          isActive: true,
          kind: { not: "SYSTEM" },
          roles: { hasSome: rolesWith("docs.staleReport") },
        },
      });
      if (!owner) throw new BadRequestError("Page owners must be IT staff with an active account.");
    }
    data.ownerId = input.ownerId;
  }
  if (input.reviewDueAt !== undefined && input.reviewDueAt?.getTime() !== before.reviewDueAt?.getTime()) {
    data.reviewDueAt = input.reviewDueAt;
  }
  if (input.isSensitive !== undefined && input.isSensitive !== before.isSensitive) {
    // Section 5.2: anyone who can edit the page can mark it; only KMs and Admins can clear it.
    if (input.isSensitive) assertCan(actor, "docs.markSensitive");
    else if (!can(actor, "docs.unmarkSensitive"))
      throw new ForbiddenError("Only Knowledge Managers and Admins can clear the Sensitive flag.");
    data.isSensitive = input.isSensitive;
  }
  if (Object.keys(data).length === 0) {
    unchanged();
    return before;
  }
  const page = await tx.page.update({ where: { id: before.id }, data });
  const { isSensitive, ...rest } = data;
  if (isSensitive !== undefined) {
    await audit(tx, {
      action: isSensitive ? "page.sensitive.mark" : "page.sensitive.clear",
      entityType: "page",
      entityId: page.id,
      summary: page.title,
    });
    // The AI index: a Sensitive page's chunks and embeddings go now, in this transaction. Pages
    // including it need nothing: chunks never hold included text (PLAN.md §12.1 H).
    if (isSensitive) await removePageChunks(tx, [page.id]);
    else queueIndexPage(page.id, 0);
  }
  if (Object.keys(rest).length > 0) {
    await audit(tx, {
      action: "page.meta.update",
      entityType: "page",
      entityId: page.id,
      summary: page.title,
      before: Object.fromEntries(Object.keys(rest).map((k) => [k, before[k as keyof typeof rest]])),
      after: rest,
    });
  }
  return page;
}

export async function setPageMeta(actor: Actor, input: z.output<typeof PageMetaInput>) {
  return mutate(actor, (tx) => applyPageMeta(tx, actor, input));
}

/** The page details form: tags, owner, review date and Sensitive, saved together. */
export async function savePageDetails(
  actor: Actor,
  input: z.output<typeof PageMetaInput> & { tags: z.output<typeof TagInput>[] },
) {
  return mutate(actor, async (tx) => {
    const { tags, ...meta } = input;
    await applyTags(tx, actor, { type: "PAGE", id: input.pageId }, tags);
    return applyPageMeta(tx, actor, meta);
  });
}

/** Current values for the page details form. */
export async function getPageDetails(actor: Actor, pageId: string) {
  await assertCanOn(actor, "update", { type: "PAGE", id: pageId });
  const page = await db.page.findFirstOrThrow({
    where: { id: pageId, deletedAt: null },
    select: { isSensitive: true, reviewDueAt: true, owner: { select: { id: true, name: true, email: true } } },
  });
  return {
    tags: await getTags("PAGE", pageId),
    owner: page.owner,
    // review_due_at is a DATE column: Prisma returns UTC midnight.
    reviewDueAt: page.reviewDueAt ? page.reviewDueAt.toISOString().slice(0, 10) : null,
    isSensitive: page.isSensitive,
  };
}

/** People who can own pages (anyone holding the stale-docs report, i.e. IT staff). */
export async function ownerCandidates(actor: Actor, pageId: string, q: string) {
  await assertCanOn(actor, "update", { type: "PAGE", id: pageId });
  return db.user.findMany({
    where: {
      isActive: true,
      kind: { not: "SYSTEM" },
      roles: { hasSome: rolesWith("docs.staleReport") },
      ...(q
        ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] }
        : {}),
    },
    orderBy: { name: "asc" },
    take: 20,
    select: { id: true, name: true, email: true },
  });
}

/** Audits a view of a Sensitive page (spec: sensitive-page views are logged). */
export async function recordSensitiveView(actor: Actor, pageId: string, title: string) {
  await mutate(actor, async (tx) => {
    await audit(tx, { action: "page.view_sensitive", entityType: "page", entityId: pageId, summary: title });
  });
}

// ── "Was this helpful?"

export async function submitFeedback(actor: Actor, input: z.output<typeof FeedbackInput>) {
  return mutate(actor, async (tx) => {
    await assertCanOn(actor, "view", { type: "PAGE", id: input.pageId }, tx);
    const page = await tx.page.findFirstOrThrow({ where: { id: input.pageId }, select: { publishedRevisionId: true } });
    await tx.pageFeedback.upsert({
      where: { pageId_userId: { pageId: input.pageId, userId: actor.userId } },
      create: {
        pageId: input.pageId,
        userId: actor.userId,
        helpful: input.helpful,
        comment: input.comment || null,
        revisionId: page.publishedRevisionId,
      },
      update: { helpful: input.helpful, comment: input.comment || null, revisionId: page.publishedRevisionId },
    });
    await audit(tx, {
      action: "page.feedback",
      entityType: "page",
      entityId: input.pageId,
      after: { helpful: input.helpful },
    });
  });
}

export async function myFeedback(actor: Actor, pageId: string) {
  return db.pageFeedback.findUnique({ where: { pageId_userId: { pageId, userId: actor.userId } } });
}

/** Pages ranked by unhelpful votes, with recent comments (Knowledge Managers). */
export async function feedbackReport(actor: Actor) {
  assertCan(actor, "docs.review");
  const ids = await visibleIds(actor, "PAGE");
  const rows = await db.pageFeedback.findMany({
    where: { pageId: { in: [...ids] }, page: { deletedAt: null } },
    orderBy: { updatedAt: "desc" },
    include: {
      page: { select: { id: true, title: true, slug: true, book: { select: { slug: true, name: true } } } },
      user: { select: { name: true } },
    },
  });
  const byPage = new Map<
    string,
    {
      page: (typeof rows)[number]["page"];
      helpful: number;
      notHelpful: number;
      comments: Array<{ by: string; helpful: boolean; comment: string; at: Date }>;
    }
  >();
  for (const r of rows) {
    const e = byPage.get(r.pageId) ?? { page: r.page, helpful: 0, notHelpful: 0, comments: [] };
    if (r.helpful) e.helpful++;
    else e.notHelpful++;
    if (r.comment) e.comments.push({ by: r.user.name, helpful: r.helpful, comment: r.comment, at: r.updatedAt });
    byPage.set(r.pageId, e);
  }
  return [...byPage.values()]
    .map((e) => ({ ...e, url: pageUrl(e.page.book.slug, e.page.slug) }))
    .sort((a, b) => b.notHelpful - a.notHelpful || a.helpful - b.helpful);
}

// ── stale docs

/**
 * Published pages past their review date or due within `docs.staleDueSoonDays`, plus (when
 * asked) pages with no review date. The UI groups them by owner.
 */
export async function staleReport(actor: Actor, opts: { includeUndated?: boolean } = {}) {
  assertCan(actor, "docs.staleReport");
  const soonDays = await getSetting("docs.staleDueSoonDays");
  const ids = await visibleIds(actor, "PAGE");
  const soon = new Date(Date.now() + soonDays * 86400_000);
  const pages = await db.page.findMany({
    where: {
      id: { in: [...ids] },
      deletedAt: null,
      publishedRevisionId: { not: null },
      OR: [{ reviewDueAt: { lte: soon } }, ...(opts.includeUndated ? [{ reviewDueAt: null }] : [])],
    },
    orderBy: [{ reviewDueAt: { sort: "asc", nulls: "first" } }],
    select: {
      id: true,
      title: true,
      slug: true,
      reviewDueAt: true,
      lastReviewedAt: true,
      book: { select: { slug: true, name: true } },
      owner: { select: { id: true, name: true, email: true } },
    },
  });
  const today = businessToday();
  return pages.map((p) => ({
    ...p,
    url: pageUrl(p.book.slug, p.slug),
    status: !p.reviewDueAt
      ? ("no-date" as const)
      : isoDay(p.reviewDueAt) < today
        ? ("overdue" as const)
        : ("due-soon" as const),
  }));
}
