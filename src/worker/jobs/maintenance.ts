import { systemActor } from "@/server/actor";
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
