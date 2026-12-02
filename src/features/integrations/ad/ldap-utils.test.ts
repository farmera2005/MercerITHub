import { describe, expect, it } from "vitest";
import {
  escapeFilter,
  formatGuid,
  guidBytes,
  guidFilter,
  isDisabled,
  needsSecondFactor,
  normalizeDn,
  normalizeLogin,
  rolesFromGroups,
} from "./ldap-utils";

describe("LDAP helpers", () => {
  it("escapes filter values, so a login can't widen the search", () => {
    expect(escapeFilter("jsmith")).toBe("jsmith");
    expect(escapeFilter("*)(objectClass=*")).toBe("\\2a\\29\\28objectClass=\\2a");
    expect(escapeFilter("a\\b")).toBe("a\\5cb");
    expect(escapeFilter("x\0y")).toBe("x\\00y");
  });

  it("accepts the ways people type their account", () => {
    expect(normalizeLogin(" JSmith ")).toBe("jsmith");
    expect(normalizeLogin("CORP\\jsmith")).toBe("jsmith");
    expect(normalizeLogin("JSmith@Corp.Example")).toBe("jsmith@corp.example");
  });

  it("formats objectGUID the way AD shows it, and back", () => {
    // AD stores {01234567-89ab-cdef-0123-456789abcdef} as these bytes.
    const bytes = Buffer.from("67452301ab89efcd0123456789abcdef", "hex");
    expect(formatGuid(bytes)).toBe("01234567-89ab-cdef-0123-456789abcdef");
    expect(guidBytes("01234567-89ab-cdef-0123-456789abcdef")).toEqual(bytes);
    expect(guidFilter("01234567-89ab-cdef-0123-456789abcdef")).toBe(
      "(objectGUID=\\67\\45\\23\\01\\ab\\89\\ef\\cd\\01\\23\\45\\67\\89\\ab\\cd\\ef)",
    );
    expect(() => formatGuid(Buffer.alloc(3))).toThrow();
  });

  it("reads the disabled flag", () => {
    expect(isDisabled(512)).toBe(false);
    expect(isDisabled("514")).toBe(true);
    expect(isDisabled(66050)).toBe(true); // disabled + password never expires
    expect(isDisabled(undefined)).toBe(false);
  });

  it("maps groups to roles, whatever the DN's case and spacing", () => {
    const mapping = {
      AGENT: ["CN=IT Staff,OU=Groups,DC=corp,DC=example"],
      KNOWLEDGE_MANAGER: [],
      APPROVER: ["CN=Managers,OU=Groups,DC=corp,DC=example"],
      ADMIN: ["CN=IT Admins,OU=Groups,DC=corp,DC=example"],
    };
    expect(rolesFromGroups(["cn=it staff, ou=groups, dc=corp, dc=example"], mapping)).toEqual(["AGENT"]);
    expect(
      rolesFromGroups(
        ["CN=IT Admins,OU=Groups,DC=corp,DC=example", "CN=IT Staff,OU=Groups,DC=corp,DC=example"],
        mapping,
      ),
    ).toEqual(["AGENT", "ADMIN"]);
    expect(rolesFromGroups(["CN=Everyone,DC=corp,DC=example"], mapping)).toEqual([]);
    expect(normalizeDn("CN=A, OU=B")).toBe("cn=a,ou=b");
  });

  it("asks IT staff and Admins for a second factor, not requesters or approvers", () => {
    expect(needsSecondFactor([])).toBe(false);
    expect(needsSecondFactor(["APPROVER"])).toBe(false);
    expect(needsSecondFactor(["AGENT"])).toBe(true);
    expect(needsSecondFactor(["KNOWLEDGE_MANAGER"])).toBe(true);
    expect(needsSecondFactor(["APPROVER", "ADMIN"])).toBe(true);
  });
});
