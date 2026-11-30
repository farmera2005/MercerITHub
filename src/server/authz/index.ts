import type { Actor } from "../actor";
import { ForbiddenError } from "../errors";
import { roleAllows, type SystemAction } from "./matrix";

export type { SystemAction } from "./matrix";

/**
 * The one permission check. Never test roles anywhere else.
 * - System actions ("admin.audit", "docs.review", …) come from the role matrix.
 * - Docs content actions on shelves/books/chapters/pages arrive in §7.4 (resolved_permissions).
 */
export function can(actor: Actor | null | undefined, action: SystemAction): boolean {
  if (!actor) return false;
  return roleAllows(actor.roles, action);
}

/** Throws 403 unless `can()` allows it. */
export function assertCan(actor: Actor | null | undefined, action: SystemAction): asserts actor is Actor {
  if (!can(actor, action)) throw new ForbiddenError();
}
