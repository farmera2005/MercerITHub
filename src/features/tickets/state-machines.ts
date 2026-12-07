import type { ChangeType, TicketStatus, TicketType } from "@/generated/prisma/enums";

/**
 * Allowed status moves per record type (spec "Ticketing module", PLAN.md §10.2). Shared by the
 * service (which enforces them), the UI (which only offers these) and the API.
 */
type Machine = Partial<Record<TicketStatus, readonly TicketStatus[]>>;

const INCIDENT: Machine = {
  NEW: ["ASSIGNED", "IN_PROGRESS", "PENDING", "RESOLVED"],
  ASSIGNED: ["NEW", "IN_PROGRESS", "PENDING", "RESOLVED"],
  IN_PROGRESS: ["ASSIGNED", "PENDING", "RESOLVED"],
  PENDING: ["ASSIGNED", "IN_PROGRESS", "RESOLVED"],
  RESOLVED: ["IN_PROGRESS", "CLOSED"], // reopen, or close (by hand or 3 business days later)
  CLOSED: [],
};

// Pending isn't in the spec's request flow, but waiting on the requester (a missing detail, a
// laptop to drop off) should pause the clock for requests too.
const SERVICE_REQUEST: Machine = {
  NEW: ["AWAITING_APPROVAL", "APPROVED", "FULFILLING", "REJECTED", "CANCELLED"],
  AWAITING_APPROVAL: ["APPROVED", "REJECTED", "CANCELLED"],
  APPROVED: ["FULFILLING", "CANCELLED"],
  FULFILLING: ["PENDING", "FULFILLED", "CANCELLED"],
  PENDING: ["FULFILLING", "FULFILLED", "CANCELLED"],
  FULFILLED: ["FULFILLING", "CLOSED"],
  REJECTED: [],
  CLOSED: [],
  CANCELLED: [],
};

// Problems (PLAN.md §13.1 G). Known error publishes a KB page with the workaround; a resolved
// problem that comes back goes back to Investigating.
const PROBLEM: Machine = {
  NEW: ["INVESTIGATING", "KNOWN_ERROR", "RESOLVED", "CANCELLED"],
  INVESTIGATING: ["KNOWN_ERROR", "RESOLVED", "CANCELLED"],
  KNOWN_ERROR: ["INVESTIGATING", "RESOLVED", "CANCELLED"],
  RESOLVED: ["INVESTIGATING", "CLOSED"],
  CLOSED: [],
  CANCELLED: [],
};

// Changes (PLAN.md §13.1 H). The moves every change type may make; changeMoves() narrows them by
// type (Standard skips approval, Normal and Emergency need it) and by the review rule.
// Implementing ends with the outcome: Closed (successful), Failed or Backed out, through Review
// when a review is required. Scheduled goes back to Assessment to replan (and be approved again).
const CHANGE: Machine = {
  DRAFT: ["ASSESSMENT", "AWAITING_APPROVAL", "SCHEDULED", "CANCELLED"],
  ASSESSMENT: ["DRAFT", "AWAITING_APPROVAL", "SCHEDULED", "CANCELLED"],
  AWAITING_APPROVAL: ["ASSESSMENT", "SCHEDULED", "REJECTED", "CANCELLED"],
  SCHEDULED: ["IMPLEMENTING", "ASSESSMENT", "CANCELLED"],
  IMPLEMENTING: ["REVIEW", "CLOSED", "FAILED", "BACKED_OUT"],
  REVIEW: ["CLOSED", "FAILED", "BACKED_OUT"],
  CLOSED: [],
  REJECTED: [],
  FAILED: [],
  BACKED_OUT: [],
  CANCELLED: [],
};

const MACHINES: Record<TicketType, Machine> = { INCIDENT, SERVICE_REQUEST, PROBLEM, CHANGE };

export const TYPES_IN_USE = ["INCIDENT", "SERVICE_REQUEST", "PROBLEM"] as const satisfies readonly TicketType[];

export function initialStatus(type: TicketType): TicketStatus {
  return type === "CHANGE" ? "DRAFT" : "NEW";
}

/** Statuses a ticket of this type can move to from `from`. */
export function nextStatuses(type: TicketType, from: TicketStatus): readonly TicketStatus[] {
  return MACHINES[type][from] ?? [];
}

/**
 * The moves a change can make by hand, given its type and whether it needs a review
 * (Emergency always does). Approval decides Awaiting approval → Scheduled or Rejected, so those
 * aren't offered here; a Standard change is pre-approved, so it goes straight to Scheduled.
 */
export function changeMoves(
  changeType: ChangeType,
  from: TicketStatus,
  opts: { reviewRequired: boolean },
): TicketStatus[] {
  const review = opts.reviewRequired || changeType === "EMERGENCY";
  return nextStatuses("CHANGE", from).filter((to) => {
    if (from === "AWAITING_APPROVAL" && (to === "SCHEDULED" || to === "REJECTED")) return false;
    if (to === "AWAITING_APPROVAL") return changeType !== "STANDARD";
    if (to === "SCHEDULED") return changeType === "STANDARD";
    if (from === "IMPLEMENTING" && review) return to === "REVIEW";
    return true;
  });
}

/** What a change's final status says about how it went. */
export const CHANGE_OUTCOME_BY_STATUS = {
  CLOSED: "SUCCESSFUL",
  FAILED: "FAILED",
  BACKED_OUT: "BACKED_OUT",
} as const satisfies Partial<Record<TicketStatus, "SUCCESSFUL" | "FAILED" | "BACKED_OUT">>;

export function canMove(type: TicketType, from: TicketStatus, to: TicketStatus): boolean {
  return nextStatuses(type, from).includes(to);
}

/** Every status a type uses, in flow order (for filters and the timeline). */
export function statusesOf(type: TicketType): TicketStatus[] {
  return Object.keys(MACHINES[type]) as TicketStatus[];
}

/** Work is done; waiting for the requester to object, then closed automatically. */
export const DONE: readonly TicketStatus[] = ["RESOLVED", "FULFILLED"];
/** Nothing more happens; a reply opens a new ticket (proposal G). Failed and Backed out end a change. */
export const FINAL: readonly TicketStatus[] = ["CLOSED", "REJECTED", "CANCELLED", "FAILED", "BACKED_OUT"];
/** The SLA clocks stop while a ticket waits on someone outside IT. */
export const PAUSES_SLA: readonly TicketStatus[] = ["PENDING", "AWAITING_APPROVAL"];

export const isOpen = (s: TicketStatus) => !DONE.includes(s) && !FINAL.includes(s);
export const isFinal = (s: TicketStatus) => FINAL.includes(s);

export const STATUS_LABELS: Record<TicketStatus, string> = {
  NEW: "New",
  ASSIGNED: "Assigned",
  IN_PROGRESS: "In progress",
  PENDING: "Pending",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  AWAITING_APPROVAL: "Awaiting approval",
  APPROVED: "Approved",
  FULFILLING: "Fulfilling",
  FULFILLED: "Fulfilled",
  REJECTED: "Rejected",
  INVESTIGATING: "Investigating",
  KNOWN_ERROR: "Known error",
  DRAFT: "Draft",
  ASSESSMENT: "Assessment",
  SCHEDULED: "Scheduled",
  IMPLEMENTING: "Implementing",
  REVIEW: "Review",
  FAILED: "Failed",
  BACKED_OUT: "Backed out",
  CANCELLED: "Cancelled",
};

export const TYPE_PREFIX: Record<TicketType, string> = {
  INCIDENT: "INC",
  SERVICE_REQUEST: "REQ",
  PROBLEM: "PRB",
  CHANGE: "CHG",
};

export const TYPE_LABELS: Record<TicketType, string> = {
  INCIDENT: "Incident",
  SERVICE_REQUEST: "Service request",
  PROBLEM: "Problem",
  CHANGE: "Change",
};

/** INC-001234 */
export function ticketKey(t: { type: TicketType; number: number }): string {
  return `${TYPE_PREFIX[t.type]}-${String(t.number).padStart(6, "0")}`;
}

/** "INC-001234", "inc 1234", "#1234"-style input → type and number (for search and email subjects). */
export function parseTicketKey(text: string): { type: TicketType; number: number } | null {
  const m = text.match(/\b(INC|REQ|PRB|CHG)[-\s]?0*(\d{1,9})\b/i);
  if (!m) return null;
  const type = (Object.keys(TYPE_PREFIX) as TicketType[]).find((t) => TYPE_PREFIX[t] === m[1]!.toUpperCase())!;
  return { type, number: Number(m[2]) };
}
