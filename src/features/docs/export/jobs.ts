import "server-only";
import { z } from "zod";
import type { Actor } from "@/server/actor";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCanOn } from "@/server/authz";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { loadActor } from "@/server/load-actor";
import { logger } from "@/server/logger";
import { afterCommit, mutate } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { newStorageKey, storage } from "@/server/storage";
import { renderExport } from "./render";

/** Finished exports can be downloaded for this long, by the person who asked for them. */
export const EXPORT_TTL_DAYS = 7;

export const RequestExportInput = z.object({
  type: z.enum(["PAGE", "CHAPTER", "BOOK"]),
  id: z.uuid(),
  format: z.enum(["MARKDOWN", "HTML", "PDF"]),
});

async function titleOf(type: "PAGE" | "CHAPTER" | "BOOK", id: string): Promise<string> {
  const row =
    type === "BOOK"
      ? await db.book.findFirst({ where: { id, deletedAt: null }, select: { name: true } })
      : type === "CHAPTER"
        ? await db.chapter.findFirst({ where: { id, deletedAt: null }, select: { name: true } })
        : await db.page
            .findFirst({ where: { id, deletedAt: null }, select: { title: true } })
            .then((p) => (p ? { name: p.title } : null));
  if (!row) throw new NotFoundError();
  return row.name;
}

/** Queues an export for the worker; the result shows up on the Exports page. */
export async function requestExport(actor: Actor, input: z.output<typeof RequestExportInput>) {
  await assertCanOn(actor, "view", { type: input.type, id: input.id });
  const title = await titleOf(input.type, input.id);
  return mutate(actor, async (tx) => {
    const job = await tx.exportJob.create({
      data: { requestedById: actor.userId, entityType: input.type, entityId: input.id, title, format: input.format },
    });
    await audit(tx, {
      action: "docs.export.request",
      entityType: input.type.toLowerCase(),
      entityId: input.id,
      summary: `${title} (${input.format})`,
      after: { exportJobId: job.id },
    });
    afterCommit(() => enqueue("exports", "render", { exportId: job.id }));
    return job;
  });
}

/** Worker: builds the export as the person who asked for it (their permissions, right now). */
export async function runExportJob(exportId: string, opts: { finalAttempt?: boolean } = {}) {
  const job = await db.exportJob.findUnique({ where: { id: exportId } });
  if (!job || job.status === "DONE" || job.status === "FAILED") return { skipped: true };
  await db.exportJob.update({ where: { id: job.id }, data: { status: "RUNNING" } });
  const fail = async (error: string) => {
    await mutate(systemActor(), async (tx) => {
      await tx.exportJob.update({ where: { id: job.id }, data: { status: "FAILED", error, completedAt: new Date() } });
      await audit(tx, { action: "docs.export.failed", entityType: "export_job", entityId: job.id, after: { error } });
    });
  };
  const actor = await loadActor(job.requestedById);
  if (!actor) {
    await fail("The account that asked for this export is no longer active.");
    return { failed: true };
  }
  if (job.entityType === "SHELF") {
    await fail("Shelves can't be exported; export their books.");
    return { failed: true };
  }
  try {
    const file = await renderExport(actor, { type: job.entityType, id: job.entityId }, job.format);
    const key = `exports/${newStorageKey()}`;
    const { size, sha256 } = await storage().put(key, Buffer.from(file.body), Number.MAX_SAFE_INTEGER);
    await mutate(actor, async (tx) => {
      const a = await tx.attachment.create({
        data: {
          kind: "EXPORT",
          storageKey: key,
          filename: file.filename,
          contentType: file.contentType,
          sizeBytes: BigInt(size),
          sha256,
          // Built here from already-scanned content, so nothing to scan.
          scanStatus: "CLEAN",
          scanResult: "generated",
          scannedAt: new Date(),
          uploadedById: actor.userId,
          expiresAt: new Date(Date.now() + EXPORT_TTL_DAYS * 86400_000),
        },
      });
      await tx.exportJob.update({
        where: { id: job.id },
        data: { status: "DONE", attachmentId: a.id, completedAt: new Date(), error: null },
      });
      await audit(tx, { action: "docs.export.ready", entityType: "export_job", entityId: job.id, after: { size } });
    });
    return { done: true, size };
  } catch (err) {
    logger.error({ err, exportId }, "export failed");
    if (opts.finalAttempt) await fail(err instanceof Error ? err.message.slice(0, 300) : "Export failed.");
    else await db.exportJob.update({ where: { id: job.id }, data: { status: "QUEUED" } });
    throw err;
  }
}

export async function listMyExports(actor: Actor) {
  return db.exportJob.findMany({
    where: { requestedById: actor.userId },
    orderBy: { createdAt: "desc" },
    take: 25,
    include: {
      attachment: { select: { id: true, filename: true, sizeBytes: true, expiresAt: true, deletedAt: true } },
    },
  });
}

/** Maintenance: removes expired export files (rows stay, marked deleted, for the audit trail). */
export async function purgeExpiredExports(): Promise<{ deleted: number }> {
  const expired = await db.attachment.findMany({
    where: { kind: "EXPORT", deletedAt: null, expiresAt: { lt: new Date() } },
    select: { id: true, storageKey: true },
    take: 1000,
  });
  if (!expired.length) return { deleted: 0 };
  for (const a of expired) await storage().delete(a.storageKey);
  await mutate(systemActor(), async (tx) => {
    await tx.attachment.updateMany({
      where: { id: { in: expired.map((a) => a.id) } },
      data: { deletedAt: new Date() },
    });
    await audit(tx, { action: "docs.export.purge", entityType: "system", after: { count: expired.length } });
  });
  return { deleted: expired.length };
}
