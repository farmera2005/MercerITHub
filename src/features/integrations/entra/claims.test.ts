import { describe, expect, it } from "vitest";
import { evaluateEntraClaims, rolesFromAppRoles } from "./claims";

const TENANT = "11111111-2222-4333-8444-555555555555";
const base = {
  oid: "A0000000-0000-4000-8000-000000000001",
  tid: TENANT,
  acct: 0,
  roles: ["Agent"],
  name: "Alex Agent",
  preferred_username: "Alex.Agent@Example.com",
};

describe("evaluateEntraClaims", () => {
  it("accepts a tenant member and normalises the profile", () => {
    expect(evaluateEntraClaims(base, { tenantId: TENANT })).toEqual({
      ok: true,
      profile: {
        entraObjectId: "a0000000-0000-4000-8000-000000000001",
        email: "alex.agent@example.com",
        name: "Alex Agent",
        roles: ["AGENT"],
      },
    });
  });

  it("prefers the email claim over preferred_username", () => {
    const v = evaluateEntraClaims({ ...base, email: "alex@example.com" }, { tenantId: TENANT });
    expect(v.ok && v.profile.email).toBe("alex@example.com");
  });

  it("rejects other tenants, guests, and tokens without the acct claim", () => {
    expect(
      evaluateEntraClaims({ ...base, tid: "99999999-8888-4777-8666-555555555555" }, { tenantId: TENANT }),
    ).toMatchObject({
      ok: false,
      reason: "wrong_tenant",
    });
    expect(evaluateEntraClaims({ ...base, acct: 1 }, { tenantId: TENANT })).toMatchObject({
      ok: false,
      reason: "guest",
    });
    expect(evaluateEntraClaims({ ...base, acct: undefined }, { tenantId: TENANT })).toMatchObject({
      ok: false,
      reason: "guest",
    });
  });

  it("rejects malformed claims and missing email", () => {
    expect(evaluateEntraClaims({ ...base, oid: "nope" }, { tenantId: TENANT })).toMatchObject({
      ok: false,
      reason: "invalid_claims",
    });
    expect(evaluateEntraClaims({ ...base, preferred_username: undefined }, { tenantId: TENANT })).toMatchObject({
      ok: false,
      reason: "no_email",
    });
  });
});

describe("rolesFromAppRoles", () => {
  it("maps known app roles, ignores unknown ones, de-duplicates", () => {
    expect(rolesFromAppRoles(["Admin", "Agent", "Agent", "Helpdesk.Read", "KnowledgeManager"])).toEqual([
      "ADMIN",
      "AGENT",
      "KNOWLEDGE_MANAGER",
    ]);
    expect(rolesFromAppRoles(undefined)).toEqual([]);
  });
});
