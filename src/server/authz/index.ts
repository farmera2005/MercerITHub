import "server-only";
import type { EntityType } from "@/generated/prisma/enums";
import type { Actor } from "../actor";
import { db, type Tx } from "../db";
import { ForbiddenError, NotFoundError } from "../errors";
import {
  approvalAllows,
  calendarAllows,
  type ApprovalAccess,
  type ApprovalAction,
  type ChangeCalendarAccess,
  type ChangeCalendarAction,
} from "./approvals";
import { roleAllows, type SystemAction } from "./matrix";
import { ticketAllows, type TicketAccess, type TicketAction } from "./tickets";

export type { SystemAction } from "./matrix";
export { rolesWith } from "./matrix";
export { ticketScope, type TicketAccess, type TicketAction } from "./tickets";
export type { ApprovalAccess, ApprovalAction, ChangeCalendarAccess, ChangeCalendarAction } from "./approvals";

/** Content actions on shelves, books, chapters and pages. */
export type DocAction = "view" | "create" | "update" | "delete";
export interface DocRef {
  type: EntityType;
  id: string;
}

const COLUMN: Record<DocAction, "canView" | "canCreate" | "canUpdate" | "canDelete"> = {
  view: "canView",
  create: "canCreate",
  update: "canUpdate",
  delete: "canDelete",
};

/**
 * The one permission check. Never test roles anywhere else.
 * - `can(actor, "admin.audit")`: system actions from the role matrix (synchronous).
 * - `can(actor, "update", { type: "PAGE", id })`: content permissions from resolved_permissions
 *   (defaults + overrides + inheritance, decision 14), OR-ed across the actor's roles and groups.
 * - `can(actor, "ticket.reply", { type: "TICKET", requesterId, ... })`: tickets (authz/tickets.ts,
 *   synchronous); `ticketScope(actor)` filters lists the same way.
 * - `can(actor, "approval.decide", { type: "APPROVAL", ... })` and
 *   `can(actor, "changes.viewCalendar", { type: "CHANGE_CALENDAR", ... })`: authz/approvals.ts.
 */
export function can(actor: Actor | null | undefined, action: SystemAction): boolean;
export function can(actor: Actor | null | undefined, action: TicketAction, resource: TicketAccess): boolean;
export function can(actor: Actor | null | undefined, action: ApprovalAction, resource: ApprovalAccess): boolean;
export function can(
  actor: Actor | null | undefined,
  action: ChangeCalendarAction,
  resource: ChangeCalendarAccess,
): boolean;
export function can(
  actor: Actor | null | undefined,
  action: DocAction,
  resource: DocRef,
  client?: Tx,
): Promise<boolean>;
export function can(
  actor: Actor | null | undefined,
  action: SystemAction | DocAction | TicketAction | ApprovalAction | ChangeCalendarAction,
  resource?: DocRef | TicketAccess | ApprovalAccess | ChangeCalendarAccess,
  client?: Tx,
): boolean | Promise<boolean> {
  if (!resource) return !!actor && roleAllows(actor.roles, action as SystemAction);
  if (resource.type === "TICKET") return ticketAllows(actor, action as TicketAction, resource);
  if (resource.type === "APPROVAL") return approvalAllows(actor, action as ApprovalAction, resource);
  if (resource.type === "CHANGE_CALENDAR") return calendarAllows(actor, action as ChangeCalendarAction, resource);
  if (!actor) return Promise.resolve(false);
  return (client ?? db).resolvedPermission
    .findFirst({
      where: {
        entityType: resource.type,
        entityId: resource.id,
        principalKey: { in: actor.principalKeys },
        [COLUMN[action as DocAction]]: true,
      },
      select: { entityId: true },
    })
    .then((row) => row !== null);
}

/** Throws 403 unless the actor may perform the system action. */
export function assertCan(actor: Actor | null | undefined, action: SystemAction): asserts actor is Actor {
  if (!can(actor, action)) throw new ForbiddenError();
}

/**
 * Throws unless the actor may act on the entity. Entities the actor can't even view are
 * reported as 404, so hidden shelves/pages don't reveal that they exist.
 */
export async function assertCanOn(
  actor: Actor | null | undefined,
  action: DocAction,
  resource: DocRef,
  client?: Tx,
): Promise<void> {
  if (await can(actor, action, resource, client)) return;
  if (action !== "view" && (await can(actor, "view", resource, client))) throw new ForbiddenError();
  throw new NotFoundError();
}

/** Ids of every entity of a type the actor can view (for list filtering). */
export async function visibleIds(actor: Actor, type: EntityType, client?: Tx): Promise<Set<string>> {
  const rows = await (client ?? db).resolvedPermission.findMany({
    where: { entityType: type, principalKey: { in: actor.principalKeys }, canView: true },
    select: { entityId: true },
    distinct: ["entityId"],
  });
  return new Set(rows.map((r) => r.entityId));
}
