import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { Tx } from "./db";
import { currentMutation } from "./mutate";
import { getRequestContext } from "./request-context";

export interface AuditInput {
  /** Dotted verb, e.g. "page.update", "permission.override.create", "auth.breakglass.login". */
  action: string;
  entityType: string;
  entityId?: string | null;
  summary?: string;
  before?: unknown;
  after?: unknown;
}

/**
 * Writes an audit event in the caller's transaction. Must be called inside mutate()
 * with the tx mutate() provided, so the event commits or rolls back with the change.
 */
export async function audit(tx: Tx, input: AuditInput): Promise<void> {
  const ctx = currentMutation();
  if (!ctx) throw new Error("audit() must be called inside mutate().");
  if (ctx.tx !== tx) throw new Error("audit() must use the transaction mutate() provided.");
  const req = getRequestContext();
  const { actor } = ctx;
  await tx.auditEvent.create({
    data: {
      actorType: actor.kind === "api_token" ? "API_TOKEN" : actor.kind === "system" ? "SYSTEM" : "USER",
      actorId: actor.userId,
      apiTokenId: actor.apiTokenId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      summary: input.summary,
      before: toJson(input.before),
      after: toJson(input.after),
      ipAddress: req?.ipAddress,
      userAgent: req?.userAgent,
      requestId: req?.requestId,
    },
  });
  ctx.audits += 1;
}

/**
 * Keeps only the fields that differ, so audit rows stay small.
 * Pass plain objects (e.g. the row before and after an update).
 */
export function changedFields<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
): { before: Partial<T>; after: Partial<T> } {
  const b: Partial<T> = {};
  const a: Partial<T> = {};
  for (const key of Object.keys(after) as Array<keyof T>) {
    if (!sameValue(before[key], after[key])) {
      b[key] = before[key];
      a[key] = after[key];
    }
  }
  return { before: b, after: a };
}

function sameValue(x: unknown, y: unknown): boolean {
  return JSON.stringify(normalise(x)) === JSON.stringify(normalise(y));
}

function normalise(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value ?? null, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

function toJson(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined) return undefined;
  return normalise(value) as Prisma.InputJsonValue;
}
