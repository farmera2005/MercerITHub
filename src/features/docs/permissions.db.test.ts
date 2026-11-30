import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { principalKeysFor, type Actor } from "@/server/actor";
import { can, visibleIds } from "@/server/authz";
import { recomputeResolvedPermissions } from "@/server/authz/resolved-permissions";
import { db } from "@/server/db";
import type { Role } from "@/generated/prisma/enums";
import { bootstrap } from "../../../scripts/bootstrap";
import { setOverrides, setRoleDefault } from "./permissions";

function actor(roles: Role[], groupIds: string[] = []): Actor {
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: "00000000-0000-7000-8000-000000000001",
    displayName: "t",
    roles: all,
    groupIds,
    principalKeys: principalKeysFor(all, groupIds),
  };
}

const admin = actor(["ADMIN"]);
const agent = actor(["AGENT"]);
const requester = actor([]);

async function seedTree() {
  const network = await db.shelf.create({ data: { slug: "t-network", name: "T Network" } });
  const security = await db.shelf.create({ data: { slug: "t-security", name: "T Security" } });
  const firewall = await db.book.create({ data: { slug: "firewall", name: "Firewall" } });
  const pentest = await db.book.create({ data: { slug: "pentest", name: "Pentest" } });
  await db.shelfBook.createMany({
    data: [
      { shelfId: network.id, bookId: firewall.id },
      { shelfId: security.id, bookId: firewall.id },
      { shelfId: security.id, bookId: pentest.id },
    ],
  });
  const page = await db.page.create({ data: { bookId: pentest.id, slug: "scope", title: "Pentest scope" } });
  const group = await db.group.create({ data: { name: "IT-Security", source: "ENTRA" } });
  await recomputeResolvedPermissions(db); // the real create services do this in their transaction
  return { network, security, firewall, pentest, page, group };
}

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
});

describe("resolved permissions", () => {
  it("recomputes from role defaults and only writes differences", async () => {
    await seedTree();
    expect(await db.resolvedPermission.count()).toBeGreaterThan(0);
    expect(await recomputeResolvedPermissions(db)).toEqual({ inserted: 0, updated: 0, deleted: 0 });
    await db.resolvedPermission.deleteMany({ where: { principalKey: "role:AGENT" } });
    const repaired = await recomputeResolvedPermissions(db);
    expect(repaired.inserted).toBeGreaterThan(0);
    expect(repaired.deleted).toBe(0);
  });

  it("restricting a shelf to a group hides books that are only on it (decision 14)", async () => {
    const t = await seedTree();
    await setOverrides(admin, {
      entity: { type: "SHELF", id: t.security.id },
      grants: [{ principalType: "GROUP", groupId: t.group.id, view: true, create: true, update: true, delete: false }],
    });
    const secAgent = actor(["AGENT"], [t.group.id]);

    expect(await can(agent, "view", { type: "SHELF", id: t.security.id })).toBe(false);
    expect(await can(agent, "view", { type: "BOOK", id: t.firewall.id })).toBe(true); // also on Network
    expect(await can(agent, "view", { type: "BOOK", id: t.pentest.id })).toBe(false);
    expect(await can(agent, "view", { type: "PAGE", id: t.page.id })).toBe(false);
    expect(await can(secAgent, "update", { type: "PAGE", id: t.page.id })).toBe(true);
    expect(await can(secAgent, "delete", { type: "PAGE", id: t.page.id })).toBe(false);
    // Admins always keep full access to restricted items (decision 20)
    expect(await can(admin, "delete", { type: "PAGE", id: t.page.id })).toBe(true);
    expect([...(await visibleIds(agent, "BOOK"))].sort()).toEqual([t.firewall.id]);

    const ev = await db.auditEvent.findFirstOrThrow({ where: { action: "permission.override.set" } });
    expect(ev.entityId).toBe(t.security.id);
  });

  it("clearing overrides restores inheritance", async () => {
    const t = await seedTree();
    await setOverrides(admin, { entity: { type: "PAGE", id: t.page.id }, grants: [] });
    expect(await can(admin, "view", { type: "PAGE", id: t.page.id })).toBe(true);
    expect(await can(agent, "view", { type: "PAGE", id: t.page.id })).toBe(false);
    await setOverrides(admin, { entity: { type: "PAGE", id: t.page.id }, grants: null });
    expect(await can(agent, "view", { type: "PAGE", id: t.page.id })).toBe(true);
  });

  it("deactivating a group removes its access but keeps the restriction", async () => {
    const t = await seedTree();
    await setOverrides(admin, {
      entity: { type: "BOOK", id: t.pentest.id },
      grants: [
        { principalType: "GROUP", groupId: t.group.id, view: true, create: false, update: false, delete: false },
      ],
    });
    await db.group.update({ where: { id: t.group.id }, data: { isActive: false } });
    await recomputeResolvedPermissions(db);
    expect(await can(actor(["AGENT"], [t.group.id]), "view", { type: "BOOK", id: t.pentest.id })).toBe(false);
    expect(await can(agent, "view", { type: "BOOK", id: t.pentest.id })).toBe(false);
  });

  it("role defaults changes apply everywhere and are audited", async () => {
    const t = await seedTree();
    expect(await can(requester, "view", { type: "SHELF", id: t.network.id })).toBe(false);
    await setRoleDefault(admin, { role: "REQUESTER", view: true, create: false, update: false, delete: false });
    expect(await can(requester, "view", { type: "SHELF", id: t.network.id })).toBe(true);
    expect(await can(requester, "update", { type: "SHELF", id: t.network.id })).toBe(false);
    expect(await db.auditEvent.count({ where: { action: "permission.role_default.update" } })).toBe(1);
  });

  it("only users who may manage permissions can set overrides", async () => {
    const t = await seedTree();
    await expect(setOverrides(agent, { entity: { type: "SHELF", id: t.network.id }, grants: [] })).rejects.toThrow(
      /permission/,
    );
    await expect(
      setRoleDefault(agent, { role: "AGENT", view: true, create: true, update: true, delete: true }),
    ).rejects.toThrow();
  });
});
