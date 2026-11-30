import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { db } from "@/server/db";
import type { GraphClient, GraphUser } from "./graph";
import { buildSiteMatcher, syncEntraDirectory } from "./sync";

const OID = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const GROUP_OID = "c0000000-0000-4000-8000-000000000001";

function fakeGraph(users: GraphUser[], groupMembers: Record<string, string[]> = {}): GraphClient {
  return {
    async *listUsers() {
      for (const u of users) yield u;
    },
    async listGroupMemberIds(id) {
      return groupMembers[id] ?? [];
    },
    async searchGroups() {
      return [];
    },
    async getGroup() {
      return null;
    },
  };
}

const boss: GraphUser = { id: OID(1), displayName: "Pat Boss", mail: "pat@example.com", officeLocation: "Celina HQ" };
const worker: GraphUser = {
  id: OID(2),
  displayName: "Jo Worker",
  userPrincipalName: "Jo.Worker@example.com",
  officeLocation: "celina hq",
  jobTitle: "Grain Merchandiser",
  manager: { id: OID(1) },
};
const guest: GraphUser = { id: OID(3), displayName: "Guest", mail: "guest@partner.test", userType: "Guest" };

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
});

describe("syncEntraDirectory", () => {
  it("creates members, maps sites and managers, skips guests", async () => {
    const site = await db.site.create({ data: { name: "Celina", officeLocationAliases: ["Celina HQ"] } });
    const result = await syncEntraDirectory(fakeGraph([boss, worker, guest]));
    expect(result.users).toMatchObject({ seen: 2, created: 2 });

    const jo = await db.user.findFirstOrThrow({
      where: { email: "jo.worker@example.com" },
      include: { manager: true },
    });
    expect(jo).toMatchObject({ kind: "ENTRA", entraObjectId: OID(2), siteId: site.id, jobTitle: "Grain Merchandiser" });
    expect(jo.manager?.email).toBe("pat@example.com");
    expect(await db.user.count({ where: { email: "guest@partner.test" } })).toBe(0);
    expect(await db.auditEvent.count({ where: { action: "entra.sync.users" } })).toBeGreaterThan(0);
  });

  it("links an existing user by email, deactivates leavers and revokes their sessions", async () => {
    const existing = await db.user.create({ data: { name: "Pat", email: "pat@example.com", kind: "ENTRA" } });
    await syncEntraDirectory(fakeGraph([boss, worker]));
    expect((await db.user.findUniqueOrThrow({ where: { id: existing.id } })).entraObjectId).toBe(OID(1));

    const jo = await db.user.findFirstOrThrow({ where: { entraObjectId: OID(2) } });
    await db.session.create({ data: { token: "t1", userId: jo.id, expiresAt: new Date(Date.now() + 3600_000) } });

    const result = await syncEntraDirectory(fakeGraph([boss]));
    expect(result.users.deactivated).toBe(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: jo.id } })).isActive).toBe(false);
    expect(await db.session.count({ where: { userId: jo.id } })).toBe(0);
  });

  it("never deactivates everyone when Graph returns no users", async () => {
    await syncEntraDirectory(fakeGraph([boss, worker]));
    const result = await syncEntraDirectory(fakeGraph([]));
    expect(result.users.deactivated).toBe(0);
    expect(await db.user.count({ where: { kind: "ENTRA", isActive: true } })).toBe(2);
  });

  it("syncs registered group membership (adds and removes)", async () => {
    const group = await db.group.create({ data: { name: "IT-Security", source: "ENTRA", entraObjectId: GROUP_OID } });
    let r = await syncEntraDirectory(fakeGraph([boss, worker], { [GROUP_OID]: [OID(1), OID(2)] }));
    expect(r.groups).toMatchObject({ synced: 1, membersAdded: 2, membersRemoved: 0 });
    r = await syncEntraDirectory(fakeGraph([boss, worker], { [GROUP_OID]: [OID(2)] }));
    expect(r.groups).toMatchObject({ membersAdded: 0, membersRemoved: 1 });
    const members = await db.groupMember.findMany({ where: { groupId: group.id }, include: { user: true } });
    expect(members.map((m) => m.user.email)).toEqual(["jo.worker@example.com"]);
  });
});

describe("buildSiteMatcher", () => {
  it("matches names and aliases case-insensitively", () => {
    const match = buildSiteMatcher([{ id: "s1", name: "Celina", officeLocationAliases: ["Celina HQ", "CEL-01"] }]);
    expect(match("celina")).toBe("s1");
    expect(match(" cel-01 ")).toBe("s1");
    expect(match("Coldwater")).toBeNull();
    expect(match(null)).toBeNull();
  });
});
