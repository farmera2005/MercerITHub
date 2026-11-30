import { describe, expect, it } from "vitest";
import { principalKeysFor, type Actor } from "../actor";
import type { Role } from "@/generated/prisma/enums";
import { can } from "./index";

function actor(...roles: Role[]): Actor {
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: "u",
    displayName: "u",
    roles: all,
    groupIds: [],
    principalKeys: principalKeysFor(all, []),
  };
}

describe("can() — system actions", () => {
  it("denies anonymous callers everything", () => {
    expect(can(null, "admin.access")).toBe(false);
    expect(can(undefined, "docs.review")).toBe(false);
  });

  it("gives requesters and approvers no admin or KM powers", () => {
    for (const a of [actor(), actor("APPROVER")]) {
      expect(can(a, "admin.access")).toBe(false);
      expect(can(a, "docs.review")).toBe(false);
      expect(can(a, "docs.markSensitive")).toBe(false);
    }
  });

  it("lets agents mark (not unmark) Sensitive, but not review or administer", () => {
    const a = actor("AGENT");
    expect(can(a, "docs.markSensitive")).toBe(true);
    expect(can(a, "docs.unmarkSensitive")).toBe(false);
    expect(can(a, "docs.review")).toBe(false);
    expect(can(a, "docs.publishDirectly")).toBe(false);
    expect(can(a, "admin.access")).toBe(false);
  });

  it("lets knowledge managers review and publish directly, not administer", () => {
    const km = actor("KNOWLEDGE_MANAGER");
    expect(can(km, "docs.review")).toBe(true);
    expect(can(km, "docs.publishDirectly")).toBe(true);
    expect(can(km, "admin.settings")).toBe(false);
  });

  it("combines roles (decision 12b)", () => {
    const multi = actor("AGENT", "KNOWLEDGE_MANAGER");
    expect(can(multi, "docs.review")).toBe(true);
    expect(can(multi, "docs.markSensitive")).toBe(true);
  });

  it("gives admins everything", () => {
    const admin = actor("ADMIN");
    expect(can(admin, "admin.audit")).toBe(true);
    expect(can(admin, "docs.unmarkSensitive")).toBe(true);
  });
});
