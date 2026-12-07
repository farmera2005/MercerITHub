import { describe, expect, it } from "vitest";
import {
  canMove,
  CHANGE_OUTCOME_BY_STATUS,
  changeMoves,
  isFinal,
  isOpen,
  nextStatuses,
  parseTicketKey,
  statusesOf,
  STATUS_LABELS,
  ticketKey,
} from "./state-machines";

describe("incident status flow", () => {
  it("follows New > Assigned > In progress > Pending > Resolved > Closed", () => {
    expect(canMove("INCIDENT", "NEW", "ASSIGNED")).toBe(true);
    expect(canMove("INCIDENT", "ASSIGNED", "IN_PROGRESS")).toBe(true);
    expect(canMove("INCIDENT", "IN_PROGRESS", "PENDING")).toBe(true);
    expect(canMove("INCIDENT", "PENDING", "IN_PROGRESS")).toBe(true);
    expect(canMove("INCIDENT", "IN_PROGRESS", "RESOLVED")).toBe(true);
    expect(canMove("INCIDENT", "RESOLVED", "CLOSED")).toBe(true);
  });

  it("reopens from Resolved, never from Closed, and has no request statuses", () => {
    expect(canMove("INCIDENT", "RESOLVED", "IN_PROGRESS")).toBe(true);
    expect(nextStatuses("INCIDENT", "CLOSED")).toEqual([]);
    expect(canMove("INCIDENT", "NEW", "CLOSED")).toBe(false); // resolve first (code and notes)
    expect(canMove("INCIDENT", "NEW", "AWAITING_APPROVAL")).toBe(false);
    expect(statusesOf("INCIDENT")).not.toContain("FULFILLED");
  });
});

describe("service request status flow", () => {
  it("follows New > Awaiting approval > Approved > Fulfilling > Fulfilled > Closed", () => {
    expect(canMove("SERVICE_REQUEST", "NEW", "AWAITING_APPROVAL")).toBe(true);
    expect(canMove("SERVICE_REQUEST", "AWAITING_APPROVAL", "APPROVED")).toBe(true);
    expect(canMove("SERVICE_REQUEST", "APPROVED", "FULFILLING")).toBe(true);
    expect(canMove("SERVICE_REQUEST", "FULFILLING", "FULFILLED")).toBe(true);
    expect(canMove("SERVICE_REQUEST", "FULFILLED", "CLOSED")).toBe(true);
  });

  it("can be rejected while waiting for approval, and can't skip the approval once it's asked", () => {
    expect(canMove("SERVICE_REQUEST", "AWAITING_APPROVAL", "REJECTED")).toBe(true);
    expect(canMove("SERVICE_REQUEST", "AWAITING_APPROVAL", "FULFILLING")).toBe(false);
    expect(nextStatuses("SERVICE_REQUEST", "REJECTED")).toEqual([]);
  });

  it("can wait on the requester while it's being fulfilled", () => {
    expect(canMove("SERVICE_REQUEST", "FULFILLING", "PENDING")).toBe(true);
    expect(canMove("SERVICE_REQUEST", "PENDING", "FULFILLING")).toBe(true);
  });
});

describe("problem status flow", () => {
  it("follows New > Investigating > Known error > Resolved > Closed, or Cancelled", () => {
    expect(canMove("PROBLEM", "NEW", "INVESTIGATING")).toBe(true);
    expect(canMove("PROBLEM", "INVESTIGATING", "KNOWN_ERROR")).toBe(true);
    expect(canMove("PROBLEM", "KNOWN_ERROR", "RESOLVED")).toBe(true);
    expect(canMove("PROBLEM", "RESOLVED", "CLOSED")).toBe(true);
    expect(canMove("PROBLEM", "INVESTIGATING", "CANCELLED")).toBe(true);
    expect(statusesOf("PROBLEM")).toEqual(["NEW", "INVESTIGATING", "KNOWN_ERROR", "RESOLVED", "CLOSED", "CANCELLED"]);
  });

  it("goes back to Investigating when it comes back, and has no incident or change statuses", () => {
    expect(canMove("PROBLEM", "RESOLVED", "INVESTIGATING")).toBe(true);
    expect(canMove("PROBLEM", "NEW", "CLOSED")).toBe(false);
    expect(canMove("PROBLEM", "NEW", "IN_PROGRESS")).toBe(false);
    expect(nextStatuses("PROBLEM", "CLOSED")).toEqual([]);
    expect(nextStatuses("PROBLEM", "CANCELLED")).toEqual([]);
  });
});

describe("change status flow", () => {
  it("follows Draft > Assessment > Awaiting approval > Scheduled > Implementing > Review > Closed", () => {
    for (const [from, to] of [
      ["DRAFT", "ASSESSMENT"],
      ["ASSESSMENT", "AWAITING_APPROVAL"],
      ["AWAITING_APPROVAL", "SCHEDULED"],
      ["SCHEDULED", "IMPLEMENTING"],
      ["IMPLEMENTING", "REVIEW"],
      ["REVIEW", "CLOSED"],
    ] as const)
      expect(canMove("CHANGE", from, to), `${from} > ${to}`).toBe(true);
  });

  it("ends Rejected, Failed, Backed out or Cancelled, and those are final", () => {
    expect(canMove("CHANGE", "AWAITING_APPROVAL", "REJECTED")).toBe(true);
    expect(canMove("CHANGE", "IMPLEMENTING", "FAILED")).toBe(true);
    expect(canMove("CHANGE", "REVIEW", "BACKED_OUT")).toBe(true);
    expect(canMove("CHANGE", "SCHEDULED", "CANCELLED")).toBe(true);
    for (const s of ["CLOSED", "REJECTED", "FAILED", "BACKED_OUT", "CANCELLED"] as const) {
      expect(nextStatuses("CHANGE", s)).toEqual([]);
      expect(isFinal(s)).toBe(true);
    }
    expect(canMove("CHANGE", "IMPLEMENTING", "CANCELLED")).toBe(false); // it started: say how it went
    expect(canMove("CHANGE", "DRAFT", "IMPLEMENTING")).toBe(false);
    expect(CHANGE_OUTCOME_BY_STATUS).toEqual({ CLOSED: "SUCCESSFUL", FAILED: "FAILED", BACKED_OUT: "BACKED_OUT" });
  });

  it("a Normal change goes through approval: never straight to Scheduled, and approval decides by itself", () => {
    const opts = { reviewRequired: false };
    expect(changeMoves("NORMAL", "DRAFT", opts)).toEqual(["ASSESSMENT", "AWAITING_APPROVAL", "CANCELLED"]);
    expect(changeMoves("NORMAL", "ASSESSMENT", opts)).toEqual(["DRAFT", "AWAITING_APPROVAL", "CANCELLED"]);
    // Approve and Reject are the approval's; by hand it can only be withdrawn or cancelled.
    expect(changeMoves("NORMAL", "AWAITING_APPROVAL", opts)).toEqual(["ASSESSMENT", "CANCELLED"]);
    // Replanning a scheduled change sends it back for approval.
    expect(changeMoves("NORMAL", "SCHEDULED", opts)).toEqual(["IMPLEMENTING", "ASSESSMENT", "CANCELLED"]);
    expect(changeMoves("NORMAL", "IMPLEMENTING", opts)).toEqual(["REVIEW", "CLOSED", "FAILED", "BACKED_OUT"]);
  });

  it("a Standard change is pre-approved: straight to Scheduled, never to approval", () => {
    const opts = { reviewRequired: false };
    expect(changeMoves("STANDARD", "DRAFT", opts)).toEqual(["ASSESSMENT", "SCHEDULED", "CANCELLED"]);
    expect(changeMoves("STANDARD", "ASSESSMENT", opts)).toEqual(["DRAFT", "SCHEDULED", "CANCELLED"]);
  });

  it("an Emergency change, or any change that needs a review, goes through Review before it ends", () => {
    expect(changeMoves("EMERGENCY", "IMPLEMENTING", { reviewRequired: false })).toEqual(["REVIEW"]);
    expect(changeMoves("NORMAL", "IMPLEMENTING", { reviewRequired: true })).toEqual(["REVIEW"]);
    expect(changeMoves("EMERGENCY", "REVIEW", { reviewRequired: true })).toEqual(["CLOSED", "FAILED", "BACKED_OUT"]);
    expect(changeMoves("EMERGENCY", "DRAFT", { reviewRequired: true })).toEqual([
      "ASSESSMENT",
      "AWAITING_APPROVAL",
      "CANCELLED",
    ]);
  });
});

describe("helpers", () => {
  it("knows which statuses are open, done and final", () => {
    expect(isOpen("PENDING")).toBe(true);
    expect(isOpen("RESOLVED")).toBe(false);
    expect(isFinal("RESOLVED")).toBe(false);
    expect(isFinal("REJECTED")).toBe(true);
    expect(STATUS_LABELS.AWAITING_APPROVAL).toBe("Awaiting approval");
  });

  it("formats and reads ticket numbers", () => {
    expect(ticketKey({ type: "INCIDENT", number: 1234 })).toBe("INC-001234");
    expect(ticketKey({ type: "SERVICE_REQUEST", number: 7 })).toBe("REQ-000007");
    expect(parseTicketKey("Re: [INC-001234] Printer jammed")).toEqual({ type: "INCIDENT", number: 1234 });
    expect(parseTicketKey("about req 77")).toEqual({ type: "SERVICE_REQUEST", number: 77 });
    expect(parseTicketKey("INCIDENT report")).toBeNull();
  });
});
