import type { Actor } from "../actor";
import { roleAllows } from "./matrix";

/**
 * Who may do what on one ticket (decision 33). Agents and Admins work every ticket. The people a
 * ticket is about (requester, on-behalf-of, CC) see it and reply in public. Approvers see the
 * tickets they're asked to decide. Internal notes are for agents only.
 */
export type TicketAction =
  | "ticket.view"
  | "ticket.reply" // public reply (portal, email)
  | "ticket.note" // internal note
  | "ticket.update" // fields, status, assignment
  | "ticket.rate" // CSAT, by the requester
  | "ticket.confirm" // "It's fixed": the requester closes a resolved ticket (Teams)
  | "ticket.viewInternal"; // see internal notes, SLA details, audit history

/** What the check needs to know about the ticket. */
export interface TicketAccess {
  type: "TICKET";
  requesterId: string;
  onBehalfOfId?: string | null;
  /** CC'd and watching users. */
  participantIds?: readonly string[];
  /** People and groups asked to approve it (any status). */
  approverIds?: readonly string[];
  approverGroupIds?: readonly string[];
}

export function ticketAllows(actor: Actor | null | undefined, action: TicketAction, t: TicketAccess): boolean {
  if (!actor) return false;
  if (roleAllows(actor.roles, "tickets.work")) return true;
  const isRequester = t.requesterId === actor.userId || t.onBehalfOfId === actor.userId;
  const isParticipant = isRequester || (t.participantIds ?? []).includes(actor.userId);
  const isApprover =
    (t.approverIds ?? []).includes(actor.userId) || (t.approverGroupIds ?? []).some((g) => actor.groupIds.includes(g));
  switch (action) {
    case "ticket.view":
      return isParticipant || isApprover;
    case "ticket.reply":
      return isParticipant;
    case "ticket.rate":
    case "ticket.confirm":
      return isRequester;
    default:
      return false;
  }
}

/**
 * The tickets an actor may list, as a Prisma `where` (combine with AND). Agents: all of them.
 * Everyone else: theirs, the ones they're copied on, and the ones waiting for their approval.
 */
export function ticketScope(actor: Actor) {
  if (roleAllows(actor.roles, "tickets.work")) return {};
  return {
    OR: [
      { requesterId: actor.userId },
      { onBehalfOfId: actor.userId },
      { participants: { some: { userId: actor.userId } } },
      { approvals: { some: { approverId: actor.userId } } },
      ...(actor.groupIds.length ? [{ approvals: { some: { groupId: { in: actor.groupIds } } } }] : []),
    ],
  };
}
