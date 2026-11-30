import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";

export const AuditQuery = z.object({
  q: z.string().trim().max(200).optional(), // matches action, summary, entity id
  action: z.string().trim().max(100).optional(), // prefix, e.g. "auth." or "page.update"
  entityType: z.string().trim().max(50).optional(),
  actorId: z.uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
});
export type AuditQuery = z.output<typeof AuditQuery>;

export const AUDIT_PAGE_SIZE = 50;

export function auditWhere(q: AuditQuery): Prisma.AuditEventWhereInput {
  const where: Prisma.AuditEventWhereInput = {};
  if (q.action) where.action = { startsWith: q.action };
  if (q.entityType) where.entityType = q.entityType;
  if (q.actorId) where.actorId = q.actorId;
  if (q.from || q.to) where.occurredAt = { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) };
  if (q.q) {
    where.OR = [
      { action: { contains: q.q, mode: "insensitive" } },
      { summary: { contains: q.q, mode: "insensitive" } },
      { entityId: q.q },
      { ipAddress: q.q },
    ];
  }
  return where;
}

export async function listAuditEvents(q: AuditQuery) {
  const where = auditWhere(q);
  const [total, events] = await Promise.all([
    db.auditEvent.count({ where }),
    db.auditEvent.findMany({
      where,
      orderBy: { occurredAt: "desc" },
      skip: (q.page - 1) * AUDIT_PAGE_SIZE,
      take: AUDIT_PAGE_SIZE,
      include: { actor: { select: { id: true, name: true } } },
    }),
  ]);
  return { total, events };
}

const CSV_COLUMNS = [
  "occurred_at",
  "actor",
  "actor_type",
  "action",
  "entity_type",
  "entity_id",
  "summary",
  "ip_address",
  "request_id",
  "before",
  "after",
];

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
  // Neutralise spreadsheet formulas (CSV injection) and quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Streams matching audit events as CSV (max 100k rows), newest first. */
export function auditCsvStream(q: AuditQuery): ReadableStream<Uint8Array> {
  const where = auditWhere(q);
  const enc = new TextEncoder();
  let cursor: string | undefined;
  let sent = 0;
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(enc.encode(CSV_COLUMNS.join(",") + "\n"));
    },
    async pull(controller) {
      const batch = await db.auditEvent.findMany({
        where,
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        take: 1000,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: { actor: { select: { name: true } } },
      });
      if (batch.length === 0 || sent >= 100_000) return controller.close();
      cursor = batch[batch.length - 1]!.id;
      sent += batch.length;
      const lines = batch.map((e) =>
        [
          e.occurredAt.toISOString(),
          e.actor?.name,
          e.actorType,
          e.action,
          e.entityType,
          e.entityId,
          e.summary,
          e.ipAddress,
          e.requestId,
          e.before,
          e.after,
        ]
          .map(csvCell)
          .join(","),
      );
      controller.enqueue(enc.encode(lines.join("\n") + "\n"));
    },
  });
}
