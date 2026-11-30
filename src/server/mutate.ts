import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Actor } from "./actor";
import { db, type Tx } from "./db";
import { AuditMissingError } from "./errors";
import { logger } from "./logger";

interface MutationContext {
  actor: Actor;
  tx: Tx;
  audits: number;
  /** Set by unchanged(): the mutation found nothing to write, so no audit event is needed. */
  unchanged: boolean;
  afterCommit: Array<() => unknown | Promise<unknown>>;
}

const storage = new AsyncLocalStorage<MutationContext>();

export function currentMutation(): MutationContext | undefined {
  return storage.getStore();
}

export interface MutateOptions {
  /** Prisma interactive transaction timeout in ms (default 15 s; imports may raise it). */
  timeout?: number;
  isolationLevel?: "ReadCommitted" | "RepeatableRead" | "Serializable";
}

/**
 * The only way to write data. Runs `fn` in one transaction and requires at least one
 * `audit(tx, …)` call inside it; otherwise the transaction is rolled back.
 * Callbacks registered with `afterCommit()` (e.g. enqueueing jobs) run once it commits.
 */
export async function mutate<T>(actor: Actor, fn: (tx: Tx) => Promise<T>, opts: MutateOptions = {}): Promise<T> {
  if (storage.getStore()) {
    throw new Error("mutate() cannot be nested; pass the existing tx to the inner service instead.");
  }
  const pending: MutationContext["afterCommit"] = [];
  const result = await db.$transaction(
    async (tx) => {
      const ctx: MutationContext = { actor, tx, audits: 0, unchanged: false, afterCommit: pending };
      const value = await storage.run(ctx, () => fn(tx));
      if (ctx.audits === 0 && !ctx.unchanged) throw new AuditMissingError();
      return value;
    },
    { timeout: opts.timeout ?? 15_000, maxWait: 5_000, isolationLevel: opts.isolationLevel },
  );
  for (const cb of pending) {
    try {
      await cb();
    } catch (err) {
      logger.error({ err }, "afterCommit callback failed");
    }
  }
  return result;
}

/** Schedules work to run only if the current mutate() transaction commits. */
export function afterCommit(cb: () => unknown | Promise<unknown>): void {
  const ctx = storage.getStore();
  if (!ctx) throw new Error("afterCommit() must be called inside mutate().");
  ctx.afterCommit.push(cb);
}

/**
 * Declares that the current mutate() found nothing to change (e.g. saving the same tags again),
 * so it may finish without an audit event. Only call it on a path that wrote nothing.
 */
export function unchanged(): void {
  const ctx = storage.getStore();
  if (!ctx) throw new Error("unchanged() must be called inside mutate().");
  ctx.unchanged = true;
}
