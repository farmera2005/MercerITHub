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
  const drift = await recomputeResolvedPermissions(db, { dryRun: true });
  if (drift.inserted + drift.updated + drift.deleted === 0) return drift;
  logger.error({ drift }, "docs permission drift detected; repairing");
  return mutate(systemActor(), async (tx) => {
    const repaired = await recomputeResolvedPermissions(tx);
    await audit(tx, { action: "permission.drift_repaired", entityType: "system", after: { ...repaired } });
    return repaired;
  });
}
