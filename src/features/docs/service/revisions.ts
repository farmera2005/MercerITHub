import "server-only";
import { queueIndexPage } from "@/features/ai/indexing";
import { z } from "zod";
import type { RevisionState } from "@/generated/prisma/enums";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan, assertCanOn, can } from "@/server/authz";
import { sha256Hex } from "@/server/crypto";
import { db, type Tx } from "@/server/db";
import { BadRequestError, ConflictError, NotFoundError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { getSetting } from "@/server/settings";
import { extractBlocks, docText } from "../content/blocks";
import { ensureBlockIds } from "../content/ids";
import { extractLinks } from "../content/links";
import { renderDocHtml } from "../content/render";
import { PMDocSchema } from "../content/doc-schema";
import type { PMDoc } from "../content/types";
import { renamePage } from "./structure";

/**
 * Saving, review and publishing (PLAN.md §5.3, decisions 5 and 5a):
 * - Knowledge Managers and Admins: every save publishes.
 * - Others, page never published: Save → DRAFT, Submit → IN_REVIEW.
 * - Others, page already published: Save → IN_REVIEW; the live version stays until approved.
 * - One open (draft/in-review) revision per page: a newer submission supersedes it.
 */

export { PMDocSchema };

export const SavePageInput = z.object({
  pageId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  content: PMDocSchema,
  editorMode: z.enum(["WYSIWYG", "MARKDOWN"]).default("WYSIWYG"),
  summary: z.string().trim().max(500).optional(),
  /** The revision the author started editing from (to detect concurrent publishes). */
  baseRevisionId: z.uuid().nullish(),
  /** For never-published pages: submit for review instead of saving a draft. */
  submit: z.boolean().default(false),
});

export const ReviewInput = z.object({ revisionId: z.uuid(), comment: z.string().trim().max(2000).optional() });
export const RejectInput = z.object({
  revisionId: z.uuid(),
  comment: z.string().trim().min(1, "Say why it was rejected.").max(2000),
});
export const RestoreRevisionInput = z.object({
  pageId: z.uuid(),
  revisionId: z.uuid(),
  summary: z.string().trim().max(500).optional(),
});

export function contentHash(title: string, doc: PMDoc): string {
  return sha256Hex(JSON.stringify({ title, doc }));
}

/** Rebuilds the keyword-search blocks and the link/include graph for a page's live revision. */
async function indexLiveRevision(tx: Tx, pageId: string, revisionId: string, doc: PMDoc) {
  await tx.pageBlock.deleteMany({ where: { pageId } });
  const blocks = extractBlocks(doc);
  if (blocks.length) {
    await tx.pageBlock.createMany({
      data: blocks.map((b) => ({
        pageId,
        revisionId,
        anchor: b.anchor,
        kind: b.kind,
        position: b.position,
        headingPath: b.headingPath,
        text: b.text,
      })),
    });
  }
  await tx.pageLink.deleteMany({ where: { sourcePageId: pageId } });
  const links = extractLinks(doc).filter((l) => l.targetPageId !== pageId);
  if (links.length) {
    const existing = new Set(
      (await tx.page.findMany({ where: { id: { in: links.map((l) => l.targetPageId) } }, select: { id: true } })).map(
        (p) => p.id,
      ),
    );
    const unique = new Map(
      links
        .filter((l) => existing.has(l.targetPageId))
        .map((l) => [`${l.kind}|${l.targetPageId}|${l.anchor ?? ""}`, l]),
    );
    await tx.pageLink.createMany({
      data: [...unique.values()].map((l) => ({
        sourcePageId: pageId,
        targetPageId: l.targetPageId,
        targetAnchor: l.anchor ?? null,
        kind: l.kind,
      })),
    });
  }
}

/** Makes a revision the live version of its page. */
async function goLive(
  tx: Tx,
  actor: Actor,
  page: { id: string; title: string },
  revision: { id: string; title: string; contentJson: unknown },
) {
  const months = await getSetting("docs.reviewIntervalMonths");
  const now = new Date();
  const due = new Date(now);
  due.setMonth(due.getMonth() + months);
  if (revision.title !== page.title) await renamePage(actor, { id: page.id, title: revision.title }, tx);
  await tx.page.update({
    where: { id: page.id },
    data: {
      status: "PUBLISHED",
      publishedRevisionId: revision.id,
      pendingRevisionId: null,
      publishedAt: now,
      lastReviewedAt: now,
      reviewDueAt: due,
      updatedById: actor.userId,
    },
  });
  await tx.pageRevision.update({ where: { id: revision.id }, data: { state: "PUBLISHED" } });
  await indexLiveRevision(tx, page.id, revision.id, revision.contentJson as PMDoc);
  queueIndexPage(page.id); // the AI index (Phase 3), debounced
}

async function supersedePending(tx: Tx, pageId: string, exceptId?: string) {
  await tx.pageRevision.updateMany({
    where: { pageId, state: { in: ["DRAFT", "IN_REVIEW"] }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    data: { state: "SUPERSEDED" },
  });
}

export interface SaveResult {
  revisionId: string;
  version: number;
  state: RevisionState;
  live: boolean;
}

/**
 * Saves a new revision. `forReview` (server only, for AI-drafted articles) sends it to review
 * even for people who may publish directly.
 */
export async function savePage(
  actor: Actor,
  input: z.output<typeof SavePageInput>,
  opts: { forReview?: boolean } = {},
): Promise<SaveResult> {
  return mutate(actor, (tx) => savePageTx(tx, actor, input, opts));
}

/** savePage inside the caller's mutate() (a problem's Known error page is saved with its status change). */
export async function savePageTx(
  tx: Tx,
  actor: Actor,
  input: z.output<typeof SavePageInput>,
  opts: { forReview?: boolean } = {},
): Promise<SaveResult> {
  await assertCanOn(actor, "update", { type: "PAGE", id: input.pageId }, tx);
  const page = await tx.page.findFirst({ where: { id: input.pageId, deletedAt: null } });
  if (!page) throw new NotFoundError();
  // Someone published since this editor opened: don't silently overwrite their work.
  if (
    input.baseRevisionId !== undefined &&
    page.publishedRevisionId &&
    input.baseRevisionId !== page.publishedRevisionId
  ) {
    const pendingBase = input.baseRevisionId && input.baseRevisionId === page.pendingRevisionId;
    if (!pendingBase) {
      throw new ConflictError(
        "This page was published by someone else while you were editing. Reload to see their changes; your draft is kept.",
        {
          code: "stale_base",
        },
      );
    }
  }

  const doc = ensureBlockIds(input.content);
  const html = await renderDocHtml(doc);
  const direct = !opts.forReview && can(actor, "docs.publishDirectly");
  const neverPublished = !page.publishedRevisionId;
  const state: RevisionState = direct
    ? "PUBLISHED"
    : neverPublished
      ? input.submit
        ? "IN_REVIEW"
        : "DRAFT"
      : "IN_REVIEW";
  const version = page.currentVersion + 1;

  await supersedePending(tx, page.id);
  const revision = await tx.pageRevision.create({
    data: {
      pageId: page.id,
      version,
      state: state === "PUBLISHED" ? "IN_REVIEW" : state, // goLive() flips it
      title: input.title,
      contentJson: doc as object,
      html,
      text: docText(doc),
      contentHash: contentHash(input.title, doc),
      editorMode: input.editorMode,
      summary: input.summary || null,
      authorId: actor.userId,
      baseRevisionId: input.baseRevisionId ?? page.publishedRevisionId,
      submittedAt: state === "IN_REVIEW" ? new Date() : null,
      ...(state === "PUBLISHED" ? { reviewedById: actor.userId, reviewedAt: new Date() } : {}),
    },
  });
  await tx.page.update({ where: { id: page.id }, data: { currentVersion: version, updatedById: actor.userId } });

  if (state === "PUBLISHED") {
    await goLive(tx, actor, page, revision);
  } else {
    await tx.page.update({
      where: { id: page.id },
      data: {
        pendingRevisionId: revision.id,
        ...(neverPublished ? { status: state === "IN_REVIEW" ? "IN_REVIEW" : "DRAFT", title: input.title } : {}),
      },
    });
    if (neverPublished && input.title !== page.title) await renamePage(actor, { id: page.id, title: input.title }, tx);
  }
  await tx.pageDraft.deleteMany({ where: { pageId: page.id, userId: actor.userId } });
  await audit(tx, {
    action: state === "PUBLISHED" ? "page.publish" : state === "IN_REVIEW" ? "page.submit" : "page.save_draft",
    entityType: "page",
    entityId: page.id,
    summary: `${input.title} v${version}${input.summary ? `: ${input.summary}` : ""}`,
    after: { revisionId: revision.id, version, state },
  });
  return { revisionId: revision.id, version, state, live: state === "PUBLISHED" };
}

/** Knowledge Manager approves an in-review revision: it becomes the live version. */
export async function approveRevision(actor: Actor, input: z.output<typeof ReviewInput>) {
  assertCan(actor, "docs.review");
  return mutate(actor, async (tx) => {
    const revision = await tx.pageRevision.findUnique({ where: { id: input.revisionId }, include: { page: true } });
    if (!revision || revision.page.deletedAt) throw new NotFoundError();
    await assertCanOn(actor, "view", { type: "PAGE", id: revision.pageId }, tx);
    if (revision.state !== "IN_REVIEW") throw new ConflictError("Only revisions in review can be approved.");
    await tx.pageRevision.update({
      where: { id: revision.id },
      data: { reviewedById: actor.userId, reviewedAt: new Date(), reviewComment: input.comment || null },
    });
    await goLive(tx, actor, revision.page, revision);
    await audit(tx, {
      action: "page.review.approve",
      entityType: "page",
      entityId: revision.pageId,
      summary: `${revision.title} v${revision.version}`,
      after: { revisionId: revision.id, comment: input.comment },
    });
  });
}

export async function rejectRevision(actor: Actor, input: z.output<typeof RejectInput>) {
  assertCan(actor, "docs.review");
  return mutate(actor, async (tx) => {
    const revision = await tx.pageRevision.findUnique({ where: { id: input.revisionId }, include: { page: true } });
    if (!revision || revision.page.deletedAt) throw new NotFoundError();
    await assertCanOn(actor, "view", { type: "PAGE", id: revision.pageId }, tx);
    if (revision.state !== "IN_REVIEW") throw new ConflictError("Only revisions in review can be rejected.");
    await tx.pageRevision.update({
      where: { id: revision.id },
      data: { state: "REJECTED", reviewedById: actor.userId, reviewedAt: new Date(), reviewComment: input.comment },
    });
    await tx.page.update({
      where: { id: revision.pageId },
      data: { pendingRevisionId: null, ...(revision.page.publishedRevisionId ? {} : { status: "DRAFT" }) },
    });
    await audit(tx, {
      action: "page.review.reject",
      entityType: "page",
      entityId: revision.pageId,
      summary: `${revision.title} v${revision.version}`,
      after: { revisionId: revision.id, comment: input.comment },
    });
  });
}

/** Restore = save an old revision's content as a new revision (same review rules). */
export async function restoreRevision(actor: Actor, input: z.output<typeof RestoreRevisionInput>): Promise<SaveResult> {
  const old = await db.pageRevision.findFirst({ where: { id: input.revisionId, pageId: input.pageId } });
  if (!old) throw new NotFoundError();
  const page = await db.page.findUniqueOrThrow({ where: { id: input.pageId } });
  const result = await savePage(actor, {
    pageId: input.pageId,
    title: old.title,
    content: old.contentJson as unknown as PMDoc,
    editorMode: old.editorMode,
    summary: input.summary || `Restored version ${old.version}`,
    baseRevisionId: page.pendingRevisionId ?? page.publishedRevisionId,
    submit: true,
  });
  await db.pageRevision.update({ where: { id: result.revisionId }, data: { restoredFromId: old.id } });
  return result;
}

/** Revision list for the History tab. */
export async function listRevisions(actor: Actor, pageId: string) {
  await assertCanOn(actor, "view", { type: "PAGE", id: pageId });
  return db.pageRevision.findMany({
    where: { pageId },
    orderBy: { version: "desc" },
    select: {
      id: true,
      version: true,
      state: true,
      title: true,
      summary: true,
      createdAt: true,
      reviewComment: true,
      restoredFromId: true,
      author: { select: { name: true } },
      reviewedBy: { select: { name: true } },
    },
  });
}

export async function getRevision(actor: Actor, pageId: string, revisionId: string) {
  await assertCanOn(actor, "view", { type: "PAGE", id: pageId });
  const r = await db.pageRevision.findFirst({
    where: { id: revisionId, pageId },
    include: { author: { select: { name: true } } },
  });
  if (!r) throw new NotFoundError();
  return r;
}

/** In-review revisions the actor may review (Knowledge Managers' queue). */
export async function reviewQueue(actor: Actor) {
  if (!can(actor, "docs.review")) return [];
  const pending = await db.pageRevision.findMany({
    where: { state: "IN_REVIEW", page: { deletedAt: null } },
    orderBy: { submittedAt: "asc" },
    include: {
      author: { select: { name: true } },
      page: {
        select: {
          id: true,
          slug: true,
          title: true,
          publishedRevisionId: true,
          book: { select: { slug: true, name: true } },
        },
      },
    },
  });
  const out = [];
  for (const r of pending) if (await can(actor, "view", { type: "PAGE", id: r.pageId })) out.push(r);
  return out;
}

/** The actor's own drafts and submissions still waiting (home page). */
export async function myPendingRevisions(actor: Actor) {
  return db.pageRevision.findMany({
    where: { authorId: actor.userId, state: { in: ["DRAFT", "IN_REVIEW", "REJECTED"] }, page: { deletedAt: null } },
    orderBy: { createdAt: "desc" },
    take: 20,
    include: {
      page: { select: { slug: true, title: true, pendingRevisionId: true, book: { select: { slug: true } } } },
    },
  });
}

export function assertValidDoc(doc: unknown): asserts doc is PMDoc {
  if (!PMDocSchema.safeParse(doc).success) throw new BadRequestError("Invalid document.");
}
