import { describe, expect, it } from "vitest";
import {
  canMove,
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
