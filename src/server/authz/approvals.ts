import type { Actor } from "../actor";
import { roleAllows } from "./matrix";

/**
 * Approvals and the change calendar (PLAN.md §13.1 H–J).
 * - `approval.decide`: the named approver, or any member of the approval's group, decides it;
 *   `approvals.override` (Admins) decides anyone's. Nobody decides an approval for their own
 *   change: the people in `excludedIds` (who raised it, who implements it) can't, override or not.
 * - `changes.viewCalendar`: agents, and members of the change approval group (decision 48).
 */
export type ApprovalAction = "approval.decide";

export interface ApprovalAccess {
  type: "APPROVAL";
  approverId: string | null;
  groupId: string | null;
  excludedIds?: readonly (string | null | undefined)[];
}

export type ChangeCalendarAction = "changes.viewCalendar";

export interface ChangeCalendarAccess {
  type: "CHANGE_CALENDAR";
  /** The `changes.approvalGroupId` setting ("" or null when none is chosen). */
  approvalGroupId: string | null;
}

export function approvalAllows(actor: Actor | null | undefined, _action: ApprovalAction, a: ApprovalAccess): boolean {
  if (!actor) return false;
  if ((a.excludedIds ?? []).includes(actor.userId)) return false;
  return (
    (!!a.approverId && a.approverId === actor.userId) ||
    (!!a.groupId && actor.groupIds.includes(a.groupId)) ||
    roleAllows(actor.roles, "approvals.override")
  );
}

export function calendarAllows(
  actor: Actor | null | undefined,
  _action: ChangeCalendarAction,
  c: ChangeCalendarAccess,
): boolean {
  if (!actor) return false;
  return roleAllows(actor.roles, "tickets.work") || (!!c.approvalGroupId && actor.groupIds.includes(c.approvalGroupId));
}
