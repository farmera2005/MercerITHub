import { describe, expect, it } from "vitest";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "../actor";
import { can, type ApprovalAccess } from "./index";

function actor(id: string, roles: Role[] = [], groupIds: string[] = []): Actor {
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: id,
    displayName: id,
    roles: all,
    groupIds,
    principalKeys: principalKeysFor(all, groupIds),
  };
}

describe("can() on approvals", () => {
  const named: ApprovalAccess = { type: "APPROVAL", approverId: "boss", groupId: null };
  const group: ApprovalAccess = { type: "APPROVAL", approverId: null, groupId: "g-cab" };

  it("lets the named approver decide, and nobody else but an override", () => {
    expect(can(actor("boss"), "approval.decide", named)).toBe(true);
    expect(can(actor("kim"), "approval.decide", named)).toBe(false);
    expect(can(actor("alex", ["AGENT"]), "approval.decide", named)).toBe(false); // working tickets isn't deciding them
    expect(can(actor("ada", ["ADMIN"]), "approval.decide", named)).toBe(true); // approvals.override
    expect(can(null, "approval.decide", named)).toBe(false);
  });

  it("lets any member of the approval's group decide", () => {
    expect(can(actor("lee", [], ["g-cab"]), "approval.decide", group)).toBe(true);
    expect(can(actor("pat", [], ["g-other"]), "approval.decide", group)).toBe(false);
  });

  it("never lets people decide an approval for their own change, even with the override", () => {
    const own: ApprovalAccess = { ...group, excludedIds: ["lee", null, "ada"] };
    expect(can(actor("lee", [], ["g-cab"]), "approval.decide", own)).toBe(false);
    expect(can(actor("ada", ["ADMIN"], ["g-cab"]), "approval.decide", own)).toBe(false);
    expect(can(actor("sam", [], ["g-cab"]), "approval.decide", own)).toBe(true);
  });
});

describe("can() on the change calendar", () => {
  it("shows it to agents and to members of the change approval group", () => {
    const cal = { type: "CHANGE_CALENDAR", approvalGroupId: "g-cab" } as const;
    expect(can(actor("alex", ["AGENT"]), "changes.viewCalendar", cal)).toBe(true);
    expect(can(actor("ada", ["ADMIN"]), "changes.viewCalendar", cal)).toBe(true);
    expect(can(actor("lee", [], ["g-cab"]), "changes.viewCalendar", cal)).toBe(true);
    expect(can(actor("kim"), "changes.viewCalendar", cal)).toBe(false);
    expect(can(actor("km", ["KNOWLEDGE_MANAGER"]), "changes.viewCalendar", cal)).toBe(false);
    expect(can(null, "changes.viewCalendar", cal)).toBe(false);
  });

  it("with no approval group chosen, only agents see it", () => {
    const cal = { type: "CHANGE_CALENDAR", approvalGroupId: null } as const;
    expect(can(actor("lee", [], ["g-cab"]), "changes.viewCalendar", cal)).toBe(false);
    expect(can(actor("alex", ["AGENT"]), "changes.viewCalendar", cal)).toBe(true);
  });
});
