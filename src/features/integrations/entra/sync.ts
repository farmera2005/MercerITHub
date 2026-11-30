import "server-only";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import type { GraphClient, GraphUser } from "./graph";

export interface SyncResult {
  users: { seen: number; created: number; updated: number; deactivated: number; reactivated: number };
  managersLinked: number;
  groups: { synced: number; membersAdded: number; membersRemoved: number };
}

const BATCH = 200;

function emailOf(u: GraphUser): string | null {
  const e = (u.mail ?? u.userPrincipalName ?? "").trim().toLowerCase();
  return e.includes("@") ? e : null;
}

/** Maps an Entra officeLocation to a site using the Admin-maintained aliases (case-insensitive). */
export function buildSiteMatcher(sites: Array<{ id: string; name: string; officeLocationAliases: string[] }>) {
  const map = new Map<string, string>();
  for (const s of sites) {
    for (const alias of [s.name, ...s.officeLocationAliases]) map.set(alias.trim().toLowerCase(), s.id);
  }
  return (officeLocation: string | null | undefined) =>
    officeLocation ? (map.get(officeLocation.trim().toLowerCase()) ?? null) : null;
}

/**
 * Nightly (and on-demand) directory sync: users (profile, manager, site, enabled state) and
 * the membership of every registered Entra group. Roles are NOT synced here; they come from
 * the app-roles claim at sign-in.
 */
export async function syncEntraDirectory(graph: GraphClient): Promise<SyncResult> {
  const result: SyncResult = {
    users: { seen: 0, created: 0, updated: 0, deactivated: 0, reactivated: 0 },
    managersLinked: 0,
    groups: { synced: 0, membersAdded: 0, membersRemoved: 0 },
  };
  const siteOf = buildSiteMatcher(await db.site.findMany({ where: { isActive: true } }));

  // ── 1. Users
  const members: GraphUser[] = [];
  for await (const u of graph.listUsers()) {
    if ((u.userType ?? "Member") !== "Member") continue; // guests are never synced
    if (!emailOf(u)) continue;
    members.push(u);
  }
  result.users.seen = members.length;

  const seenOids = new Set<string>();
  for (let i = 0; i < members.length; i += BATCH) {
    const batch = members.slice(i, i + BATCH);
    await mutate(systemActor(), async (tx) => {
      let created = 0;
      let updated = 0;
      for (const u of batch) {
        const oid = u.id.toLowerCase();
        seenOids.add(oid);
        const email = emailOf(u)!;
        const data = {
          name: u.displayName?.trim() || email,
          email,
          jobTitle: u.jobTitle ?? null,
          department: u.department ?? null,
          officeLocation: u.officeLocation ?? null,
          phone: u.businessPhones?.[0] ?? u.mobilePhone ?? null,
          siteId: siteOf(u.officeLocation),
          isActive: u.accountEnabled !== false,
          lastSyncedAt: new Date(),
        };
        const existing = await tx.user.findFirst({
          where: { OR: [{ entraObjectId: oid }, { email, kind: "ENTRA" }] },
          select: { id: true, isActive: true },
        });
        if (existing) {
          await tx.user.update({ where: { id: existing.id }, data: { ...data, entraObjectId: oid } });
          if (!existing.isActive && data.isActive) result.users.reactivated++;
          if (existing.isActive && !data.isActive) {
            result.users.deactivated++;
            await tx.session.deleteMany({ where: { userId: existing.id } });
          }
          updated++;
        } else {
          await tx.user.create({ data: { ...data, entraObjectId: oid, kind: "ENTRA" } });
          created++;
        }
      }
      result.users.created += created;
      result.users.updated += updated;
      await audit(tx, {
        action: "entra.sync.users",
        entityType: "user",
        summary: `Directory sync batch: ${created} created, ${updated} updated`,
        after: { created, updated, batchStart: i },
      });
    });
  }

  // ── 2. Managers (second pass, now that everyone exists)
  const synced = await db.user.findMany({
    where: { entraObjectId: { not: null } },
    select: { id: true, entraObjectId: true, managerId: true },
  });
  const idByOid = new Map(synced.map((u) => [u.entraObjectId!, u.id]));
  const currentManager = new Map(synced.map((u) => [u.id, u.managerId]));
  const managerChanges = members
    .map((u) => ({
      userId: idByOid.get(u.id.toLowerCase())!,
      managerId: (u.manager && idByOid.get(u.manager.id.toLowerCase())) ?? null,
    }))
    .filter((m) => m.userId && currentManager.get(m.userId) !== m.managerId);
  for (let i = 0; i < managerChanges.length; i += BATCH) {
    const batch = managerChanges.slice(i, i + BATCH);
    await mutate(systemActor(), async (tx) => {
      for (const m of batch) await tx.user.update({ where: { id: m.userId }, data: { managerId: m.managerId } });
      await audit(tx, {
        action: "entra.sync.managers",
        entityType: "user",
        after: { changed: batch.length, batchStart: i },
      });
    });
    result.managersLinked += batch.length;
  }

  // ── 3. Users no longer in the directory → deactivated (guard: never on an empty result)
  if (members.length > 0) {
    const gone = await db.user.findMany({
      where: { kind: "ENTRA", isActive: true, entraObjectId: { notIn: [...seenOids] } },
      select: { id: true, email: true },
    });
    if (gone.length > 0) {
      await mutate(systemActor(), async (tx) => {
        await tx.user.updateMany({ where: { id: { in: gone.map((g) => g.id) } }, data: { isActive: false } });
        await tx.session.deleteMany({ where: { userId: { in: gone.map((g) => g.id) } } });
        await audit(tx, {
          action: "entra.sync.deactivate",
          entityType: "user",
          summary: `Deactivated ${gone.length} user(s) no longer in Entra ID`,
          after: { emails: gone.slice(0, 100).map((g) => g.email) },
        });
      });
      result.users.deactivated += gone.length;
    }
  } else {
    logger.warn("Entra sync returned no users; skipping deactivation");
  }

  // ── 4. Registered group memberships
  const groups = await db.group.findMany({ where: { isActive: true, entraObjectId: { not: null } } });
  for (const g of groups) {
    const memberOids = await graph.listGroupMemberIds(g.entraObjectId!);
    const wanted = new Set(memberOids.map((oid) => idByOid.get(oid)).filter((id): id is string => !!id));
    const current = await db.groupMember.findMany({
      where: { groupId: g.id, source: "ENTRA" },
      select: { userId: true },
    });
    const have = new Set(current.map((m) => m.userId));
    const add = [...wanted].filter((id) => !have.has(id));
    const remove = [...have].filter((id) => !wanted.has(id));
    await mutate(systemActor(), async (tx) => {
      if (remove.length)
        await tx.groupMember.deleteMany({ where: { groupId: g.id, userId: { in: remove }, source: "ENTRA" } });
      if (add.length) {
        await tx.groupMember.createMany({
          data: add.map((userId) => ({ groupId: g.id, userId, source: "ENTRA" as const })),
          skipDuplicates: true,
        });
      }
      await tx.group.update({ where: { id: g.id }, data: { lastSyncedAt: new Date() } });
      await audit(tx, {
        action: "entra.sync.group",
        entityType: "group",
        entityId: g.id,
        summary: `${g.name}: +${add.length} / -${remove.length}`,
        after: { added: add.length, removed: remove.length, total: wanted.size },
      });
    });
    result.groups.synced++;
    result.groups.membersAdded += add.length;
    result.groups.membersRemoved += remove.length;
  }

  await db.systemState.upsert({
    where: { key: "entra.sync.last" },
    create: { key: "entra.sync.last", value: { at: new Date().toISOString(), ...result } },
    update: { value: { at: new Date().toISOString(), ...result } },
  });
  logger.info({ result }, "Entra directory sync complete");
  return result;
}
