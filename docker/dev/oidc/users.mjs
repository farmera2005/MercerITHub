// Test users for the Entra stand-in. Shared by the stand-in server and the Playwright tests.
export const TENANT_ID = process.env.OIDC_TENANT_ID ?? "11111111-2222-4333-8444-555555555555";
export const OTHER_TENANT_ID = "99999999-8888-4777-8666-555555555555";

/** `oid` values are stable so tests can refer to them. App role values match the Entra app registration. */
export const USERS = {
  "agent@ithub.test": { oid: "a0000000-0000-4000-8000-000000000001", name: "Alex Agent", roles: ["Agent"] },
  "requester@ithub.test": { oid: "a0000000-0000-4000-8000-000000000002", name: "Riley Requester", roles: [] },
  "km@ithub.test": { oid: "a0000000-0000-4000-8000-000000000003", name: "Kim Knowledge", roles: ["KnowledgeManager"] },
  "admin@ithub.test": { oid: "a0000000-0000-4000-8000-000000000004", name: "Ada Admin", roles: ["Admin"] },
  "approver@ithub.test": { oid: "a0000000-0000-4000-8000-000000000005", name: "Avery Approver", roles: ["Approver"] },
  "secagent@ithub.test": { oid: "a0000000-0000-4000-8000-000000000006", name: "Sam Security", roles: ["Agent"] },
  "multi@ithub.test": {
    oid: "a0000000-0000-4000-8000-000000000007",
    name: "Morgan Multirole",
    roles: ["Agent", "KnowledgeManager"],
  },
  "guest@partner.test": { oid: "a0000000-0000-4000-8000-000000000008", name: "Gale Guest", roles: [], acct: 1 },
  "outsider@other.test": {
    oid: "a0000000-0000-4000-8000-000000000009",
    name: "Olly Outsider",
    roles: ["Admin"],
    tid: OTHER_TENANT_ID,
  },
};
