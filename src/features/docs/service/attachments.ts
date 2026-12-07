import "server-only";
import { Readable } from "node:stream";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCanOn, can } from "@/server/authz";
import { clamScan } from "@/server/clamav";
import { db } from "@/server/db";
import { AppError, BadRequestError, NotFoundError } from "@/server/errors";
import { logger } from "@/server/logger";
import { afterCommit, mutate } from "@/server/mutate";
import { systemActor } from "@/server/actor";
import { enqueue } from "@/server/queue";
import { getSetting } from "@/server/settings";
import { newStorageKey, storage } from "@/server/storage";

/** Image types shown inline. Everything else (including SVG) is a download. */
export const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "_")
    .trim()
    .slice(0, 200);
  return cleaned || "file";
}

export async function uploadAttachment(actor: Actor, input: { pageId: string; file: File }) {
  await assertCanOn(actor, "update", { type: "PAGE", id: input.pageId });
  const page = await db.page.findFirst({ where: { id: input.pageId, deletedAt: null }, select: { id: true } });
  if (!page) throw new NotFoundError();
  if (input.file.size === 0) throw new BadRequestError("The file is empty.");
  const maxBytes = (await getSetting("files.maxUploadMb")) * 1024 * 1024;
  const contentType = input.file.type || "application/octet-stream";
  const kind = INLINE_IMAGE_TYPES.has(contentType) ? "IMAGE" : "FILE";
  const key = newStorageKey();
  const { size, sha256 } = await storage().put(key, Readable.fromWeb(input.file.stream() as never), maxBytes);
  try {
    return await mutate(actor, async (tx) => {
      const a = await tx.attachment.create({
        data: {
          kind,
          storageKey: key,
          filename: safeFilename(input.file.name),
          contentType,
          sizeBytes: BigInt(size),
          sha256,
          pageId: page.id,
          uploadedById: actor.userId,
        },
      });
      await audit(tx, {
        action: "attachment.upload",
        entityType: "attachment",
        entityId: a.id,
        summary: a.filename,
        after: { pageId: page.id, size, contentType },
      });
      afterCommit(() => enqueue("files", "scan", { attachmentId: a.id }));
      return { id: a.id, url: `/api/files/${a.id}`, filename: a.filename, kind, size, scanStatus: a.scanStatus };
    });
  } catch (err) {
    await storage().delete(key);
    throw err;
  }
}

/**
 * Files attached to a page (inline images live in the content, so they're not listed).
 * Editors also see files that are still scanning or were blocked, so they know why.
 */
export async function listPageAttachments(actor: Actor, pageId: string, opts: { includeBlocked?: boolean } = {}) {
  await assertCanOn(actor, "view", { type: "PAGE", id: pageId });
  const rows = await db.attachment.findMany({
    where: {
      pageId,
      deletedAt: null,
      kind: "FILE",
      ...(opts.includeBlocked ? {} : { scanStatus: "CLEAN" as const }),
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, filename: true, sizeBytes: true, scanStatus: true, uploadedBy: { select: { name: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    filename: r.filename,
    size: Number(r.sizeBytes),
    scanStatus: r.scanStatus,
    uploadedBy: r.uploadedBy?.name ?? null,
  }));
}

export async function deleteAttachment(actor: Actor, id: string) {
  const a = await db.attachment.findFirst({ where: { id, deletedAt: null } });
  if (!a?.pageId) throw new NotFoundError();
  await assertCanOn(actor, "update", { type: "PAGE", id: a.pageId });
  await mutate(actor, async (tx) => {
    await tx.attachment.update({ where: { id }, data: { deletedAt: new Date() } });
    await audit(tx, { action: "attachment.delete", entityType: "attachment", entityId: id, summary: a.filename });
  });
}

/** Response headers for a download: images from the allowlist display inline; everything else downloads. */
export function downloadHeaders(a: Awaited<ReturnType<typeof checkDownload>>): Record<string, string> {
  const inline = a.kind === "IMAGE" && INLINE_IMAGE_TYPES.has(a.contentType);
  return {
    "content-type": inline || a.kind === "EXPORT" ? a.contentType : "application/octet-stream",
    "content-length": String(a.sizeBytes),
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    "cache-control": "private, max-age=300",
  };
}

/**
 * Everything a download needs, after the checks: the viewer can see the page (or the ticket); the
 * file is not deleted and has been scanned clean. Exports are only for whoever requested them.
 */
export async function checkDownload(actor: Actor, id: string) {
  const a = await db.attachment.findUnique({
    where: { id },
    include: { page: { select: { id: true, deletedAt: true } } },
  });
  if (!a || a.deletedAt) throw new NotFoundError();
  if (a.kind === "EXPORT") {
    if (a.uploadedById !== actor.userId) throw new NotFoundError();
    if (a.expiresAt && a.expiresAt < new Date())
      throw new AppError(410, "Gone", "This export has expired. Export again.");
  } else {
    if (!a.pageId) {
      // A ticket's file (or one uploaded for a ticket that doesn't exist yet).
      const { assertTicketFileAccess } = await import("@/features/tickets/service/files");
      await assertTicketFileAccess(actor, a);
    } else if (!a.page || a.page.deletedAt || !(await can(actor, "view", { type: "PAGE", id: a.page.id })))
      throw new NotFoundError();
    if (a.scanStatus === "PENDING")
      throw new AppError(409, "Conflict", "This file is still being virus-scanned. Try again in a moment.");
    if (a.scanStatus !== "CLEAN") throw new AppError(410, "Gone", "This file was blocked by the virus scanner.");
  }
  return a;
}

export async function openForDownload(actor: Actor, id: string) {
  const a = await checkDownload(actor, id);
  return { attachment: a, stream: storage().get(a.storageKey) };
}

/** Ids of uploads still PENDING that were created before `olderThan`. */
export async function pendingScans(olderThan: Date): Promise<string[]> {
  const rows = await db.attachment.findMany({
    where: { scanStatus: "PENDING", deletedAt: null, createdAt: { lt: olderThan } },
    select: { id: true },
    take: 500,
  });
  return rows.map((r) => r.id);
}

/**
 * Worker: virus-scan one upload. Every outcome is audited (the file's chain of custody).
 * Infected files are quarantined (moved, not deleted) so an Admin can inspect them.
 */
export async function scanAttachment(attachmentId: string, opts: { finalAttempt?: boolean } = {}) {
  const a = await db.attachment.findUnique({ where: { id: attachmentId } });
  if (!a || a.scanStatus !== "PENDING") return { skipped: true };
  const record = (
    data: { scanStatus: "CLEAN" | "INFECTED" | "ERROR"; scanResult: string; storageKey?: string },
    summary: string,
  ) =>
    mutate(systemActor(), async (tx) => {
      await tx.attachment.update({ where: { id: a.id }, data: { ...data, scannedAt: new Date() } });
      await audit(tx, {
        action: `attachment.scan.${data.scanStatus.toLowerCase()}`,
        entityType: "attachment",
        entityId: a.id,
        summary,
        after: { scanResult: data.scanResult, pageId: a.pageId, uploadedById: a.uploadedById },
      });
    });
  let result;
  try {
    result = await clamScan(storage().get(a.storageKey));
  } catch (err) {
    const message = String((err as Error).message).slice(0, 200);
    if (opts.finalAttempt) await record({ scanStatus: "ERROR", scanResult: message }, `${a.filename}: scan failed`);
    throw err; // BullMQ retries with backoff
  }
  if (result.clean) {
    await record({ scanStatus: "CLEAN", scanResult: "OK" }, a.filename);
    return { clean: true };
  }
  const quarantineKey = `quarantine/${a.storageKey}`;
  await storage().move(a.storageKey, quarantineKey);
  await record(
    { scanStatus: "INFECTED", scanResult: result.signature, storageKey: quarantineKey },
    `${a.filename}: ${result.signature}`,
  );
  logger.warn({ attachmentId: a.id, signature: result.signature }, "infected upload quarantined");
  return { clean: false, signature: result.signature };
}

/**
 * Maintenance: files of attachments deleted more than 30 days ago (by hand, with their page from
 * the recycle bin, or expired exports) are removed from disk and their rows dropped.
 */
export async function purgeDeletedFiles(): Promise<{ removed: number }> {
  const cutoff = new Date(Date.now() - 30 * 86400_000);
  const rows = await db.attachment.findMany({
    where: { deletedAt: { lt: cutoff } },
    select: { id: true, storageKey: true },
    take: 1000,
  });
  if (!rows.length) return { removed: 0 };
  for (const r of rows) await storage().delete(r.storageKey);
  await mutate(systemActor(), async (tx) => {
    await tx.attachment.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
    await audit(tx, { action: "attachment.purge", entityType: "system", after: { count: rows.length } });
  });
  return { removed: rows.length };
}
