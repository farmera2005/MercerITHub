import { describe, expect, it } from "vitest";
import {
  impactOf,
  n1Time,
  ninjaOneTicketUrl,
  personEmail,
  personName,
  rowFingerprint,
  statusKind,
  ticketStatus,
  ticketType,
  urgencyOf,
} from "./mapping";

const STATUSES = [
  { statusId: 1000, name: "NEW" },
  { statusId: 2000, name: "OPEN" },
  { statusId: 3000, name: "WAITING" },
  { statusId: 4000, name: "PAUSED" },
  { statusId: 5000, name: "RESOLVED" },
  { statusId: 6000, name: "CLOSED" },
  { statusId: 2001, name: "With vendor", parentId: 4000 },
  { statusId: 2002, name: "Escalated", parentId: 2001 },
];

describe("NinjaOne mapping", () => {
  it("reads NinjaOne's times (seconds, or milliseconds)", () => {
    expect(n1Time(1_759_309_200)?.toISOString()).toBe("2025-10-01T09:00:00.000Z");
    expect(n1Time(1_759_309_200.5)?.toISOString()).toBe("2025-10-01T09:00:00.500Z");
    expect(n1Time(1_759_309_200_000)?.toISOString()).toBe("2025-10-01T09:00:00.000Z");
    expect(n1Time(undefined)).toBeUndefined();
    expect(n1Time(0)).toBeUndefined();
  });

  it("finds what a status means through its built-in parent", () => {
    expect(statusKind({ statusId: 1000 }, STATUSES)).toBe("new");
    expect(statusKind({ statusId: 6000, name: "CLOSED" }, STATUSES)).toBe("closed");
    expect(statusKind({ statusId: 2002, name: "Escalated", parentId: 2001 }, STATUSES)).toBe("paused");
    // Without the status list: the parent ID, then the name.
    expect(statusKind({ statusId: 7001, parentId: 5000 }, [])).toBe("resolved");
    expect(statusKind({ statusId: 7002, displayName: "Closed - duplicate" }, [])).toBe("closed");
    expect(statusKind({ statusId: 7003, displayName: "Something else" }, [])).toBe("open");
    expect(statusKind(undefined, STATUSES)).toBe("new");
  });

  it("maps types and statuses to IT Hub's flows", () => {
    expect(ticketType({ type: "INCIDENT" })).toBe("INCIDENT");
    expect(ticketType({ type: "PROBLEM" })).toBe("INCIDENT");
    expect(ticketType({ type: undefined })).toBe("INCIDENT");
    for (const t of ["QUESTION", "TASK", "SERVICE_REQUEST", "CHANGE_REQUEST", "PROJECT"]) {
      expect(ticketType({ type: t })).toBe("SERVICE_REQUEST");
    }
    expect(ticketStatus("INCIDENT", "new", false)).toEqual({ status: "NEW", pendingReason: null });
    expect(ticketStatus("INCIDENT", "new", true)).toEqual({ status: "ASSIGNED", pendingReason: null });
    expect(ticketStatus("INCIDENT", "open", true).status).toBe("IN_PROGRESS");
    expect(ticketStatus("SERVICE_REQUEST", "open", true).status).toBe("FULFILLING");
    expect(ticketStatus("INCIDENT", "waiting", true)).toEqual({ status: "PENDING", pendingReason: "USER" });
    expect(ticketStatus("SERVICE_REQUEST", "paused", true)).toEqual({ status: "PENDING", pendingReason: "VENDOR" });
    expect(ticketStatus("INCIDENT", "resolved", true).status).toBe("RESOLVED");
    expect(ticketStatus("SERVICE_REQUEST", "resolved", true).status).toBe("FULFILLED");
    expect(ticketStatus("SERVICE_REQUEST", "closed", true).status).toBe("CLOSED");
  });

  it("maps severity to impact and priority to urgency", () => {
    expect([
      impactOf("CRITICAL"),
      impactOf("MAJOR"),
      impactOf("MODERATE"),
      impactOf("MINOR"),
      impactOf(undefined),
    ]).toEqual(["HIGH", "HIGH", "MEDIUM", "LOW", "LOW"]);
    expect([urgencyOf("HIGH"), urgencyOf("MEDIUM"), urgencyOf("LOW"), urgencyOf("NONE"), urgencyOf(undefined)]).toEqual(
      ["HIGH", "MEDIUM", "LOW", "MEDIUM", "MEDIUM"],
    );
  });

  it("names people and keeps only real email addresses", () => {
    expect(personName({ firstName: "Riley", lastName: "Requester", email: "r@x.test" })).toBe("Riley Requester");
    expect(personName({ email: "r@x.test" })).toBe("r@x.test");
    expect(personName(undefined)).toBe("Someone in NinjaOne");
    expect(personEmail({ email: " Riley@X.Test " })).toBe("riley@x.test");
    expect(personEmail({ email: "not an email" })).toBeUndefined();
  });

  it("fingerprints a board row whatever the column order", () => {
    expect(rowFingerprint({ id: 1, status: "Open", lastUpdated: 5 })).toBe(
      rowFingerprint({ lastUpdated: 5, id: 1, status: "Open" }),
    );
    expect(rowFingerprint({ id: 1, status: "Open" })).not.toBe(rowFingerprint({ id: 1, status: "Closed" }));
  });

  it("links to the ticket in NinjaOne", () => {
    expect(ninjaOneTicketUrl("https://eu.ninjarmm.com/", 1201)).toBe("https://eu.ninjarmm.com/#/ticketing/ticket/1201");
  });
});
