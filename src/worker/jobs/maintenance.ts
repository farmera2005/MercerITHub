import { purgeTickets } from "@/features/tickets/service/recycle";
import { systemActor } from "@/server/actor";
import { recomputeResolvedPermissions, type RecomputeResult } from "@/server/authz/resolved-permissions";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";

const AUDIT_RETENTION_DAYS = 365;

/** Deletes audit events older than one year (spec: audit kept 1 year). The purge itself is audited. */
export async function purgeAuditEvents(): Promise<{ deleted: number }> {
  const cutoff = new Date(Date.now() - AUDIT_RETENTION_DAYS * 24 * 3600 * 1000);
  const deleted = await mutate(
    systemActor(),
    async (tx) => {
      const { count } = await tx.auditEvent.deleteMany({ where: { occurredAt: { lt: cutoff } } });
      await audit(tx, {
        action: "audit.purge",
        entityType: "audit_event",
        summary: `Purged ${count} audit events older than ${cutoff.toISOString().slice(0, 10)}`,
        after: { deleted: count, cutoff: cutoff.toISOString() },
      });
      return count;
    },
    { timeout: 120_000 },
  );
  logger.info({ deleted }, "purged old audit events");
  return { deleted };
}

/**
 * Nightly safety net: compares stored resolved_permissions with a full recompute. Any drift
 * (which should never happen) is repaired, logged at error level and audited.
 */
export async function verifyPermissions(): Promise<RecomputeResult> {
  // One consistent snapshot, so a change committing mid-check isn't reported as drift.
  const drift = await db.$transaction((tx) => recomputeResolvedPermissions(tx, { dryRun: true }), {
    isolationLevel: "RepeatableRead",
    timeout: 60_000,
  });
  if (drift.inserted + drift.updated + drift.deleted === 0) return drift;
  logger.error({ drift }, "docs permission drift detected; repairing");
  return mutate(systemActor(), async (tx) => {
    const repaired = await recomputeResolvedPermissions(tx);
    await audit(tx, { action: "permission.drift_repaired", entityType: "system", after: { ...repaired } });
    return repaired;
  });
}

/**
 * Permanently deletes docs and tickets that have been in the recycle bin for more than 30 days
 * (decision 12d). Revisions, blocks, links, drafts and attachment rows go with their page;
 * comments, emails and links with their ticket (purgeTickets); attachment files are removed by
 * the files job (§7.8).
 */
export async function purgeRecycleBin(
  now = new Date(),
): Promise<{ pages: number; chapters: number; books: number; shelves: number; tickets: number }> {
  const cutoff = new Date(now.getTime() - 30 * 86400_000);
  return mutate(
    systemActor(),
    async (tx) => {
      const pages = await tx.page.findMany({ where: { deletedAt: { lt: cutoff } }, select: { id: true } });
      const pageIds = pages.map((p) => p.id);
      if (pageIds.length) {
        await tx.page.updateMany({
          where: { id: { in: pageIds } },
          data: { publishedRevisionId: null, pendingRevisionId: null },
        });
        await tx.pageFeedback.deleteMany({ where: { pageId: { in: pageIds } } });
        await tx.pageRevision.deleteMany({ where: { pageId: { in: pageIds } } });
        await tx.attachment.updateMany({
          where: { pageId: { in: pageIds } },
          data: { pageId: null, deletedAt: new Date() },
        });
        await tx.page.deleteMany({ where: { id: { in: pageIds } } });
      }
      const chapters = await tx.chapter.deleteMany({ where: { deletedAt: { lt: cutoff }, pages: { none: {} } } });
      const books = await tx.book.deleteMany({
        where: { deletedAt: { lt: cutoff }, chapters: { none: {} }, pages: { none: {} } },
      });
      const shelves = await tx.shelf.deleteMany({ where: { deletedAt: { lt: cutoff } } });
      const tickets = await purgeTickets(tx, cutoff);
      const result = {
        pages: pageIds.length,
        chapters: chapters.count,
        books: books.count,
        shelves: shelves.count,
        tickets,
      };
      await audit(tx, { action: "recycle_bin.purge", entityType: "system", after: result });
      await recomputeResolvedPermissions(tx);
      return result;
    },
    { timeout: 300_000 },
  );
}
