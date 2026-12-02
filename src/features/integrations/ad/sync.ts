import "server-only";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import { buildSiteMatcher } from "../entra/sync";
import { withAd, type AdPerson } from "./client";
import { normalizeDn, rolesFromGroups } from "./ldap-utils";
import { adActive, loadAdSettings } from "./settings";
import { upsertFromAd } from "./sign-in";

/**
 * The nightly directory sync from AD (decision 34d), instead of the Graph sync while AD is on:
 * people (profile, office → site, enabled), their roles from the mapped groups, managers, people
 * gone from AD deactivated, and the members of registered AD groups, nested groups included.
 */
export interface AdSyncResult {
  people: { seen: number; created: number; updated: number; deactivated: number; skipped: number };
  managersLinked: number;
  groups: { synced: number; membersAdded: number; membersRemoved: number; missing: number };
}

const BATCH = 200;
export const AD_SYNC_STATE = "ad.sync.last";

export async function syncAdDirectory(now = new Date()): Promise<AdSyncResult | { skipped: true }> {
  const s = await loadAdSettings();
  if (!adActive(s)) return { skipped: true };
  const result: AdSyncResult = {
    people: { seen: 0, created: 0, updated: 0, deactivated: 0, skipped: 0 },
    managersLinked: 0,
    groups: { synced: 0, membersAdded: 0, membersRemoved: 0, missing: 0 },
  };
  const siteOf = buildSiteMatcher(await db.site.findMany({ where: { isActive: true } }));
  const registered = await db.group.findMany({ where: { isActive: true, source: "AD", adObjectGuid: { not: null } } });

  // Read everything first (one connection), then write in batches.
  const read = await withAd(s, async (ad) => {
    const people = await ad.listPeople();
    const groupsOf = new Map<string, Set<string>>();
    for (const p of people) groupsOf.set(p.guid, await ad.groupsOf(p));
    const groupDns = new Map<string, string | null>();
    for (const g of registered) groupDns.set(g.id, (await ad.getGroup(g.adObjectGuid!))?.dn ?? null);
    return { people, groupsOf, groupDns };
  });
  const { people, groupsOf, groupDns } = read;
  result.people.seen = people.length;

  // ── 1. People
  const idByGuid = new Map<string, string>();
  for (let i = 0; i < people.length; i += BATCH) {
    const batch = people.slice(i, i + BATCH);
    await mutate(systemActor(), async (tx) => {
      let created = 0;
      let updated = 0;
      for (const p of batch) {
        const roles = rolesFromGroups(groupsOf.get(p.guid) ?? [], s.roleGroups);
        const u = await upsertFromAd(tx, p, roles, { siteOf, now });
        if (!u) {
          result.people.skipped++;
          continue;
        }
        idByGuid.set(p.guid, u.id);
        if (u.created) created++;
        else updated++;
        if (!p.enabled) await tx.session.deleteMany({ where: { userId: u.id } });
      }
      result.people.created += created;
      result.people.updated += updated;
      await audit(tx, {
        action: "ad.sync.people",
        entityType: "user",
        summary: `AD sync batch: ${created} created, ${updated} updated`,
        after: { created, updated, batchStart: i },
      });
    });
  }

  // ── 2. Managers (AD names them by DN)
  const guidByDn = new Map(people.map((p: AdPerson) => [normalizeDn(p.dn), p.guid]));
  const changes: Array<{ userId: string; managerId: string | null }> = [];
  const current = new Map(
    (
      await db.user.findMany({ where: { id: { in: [...idByGuid.values()] } }, select: { id: true, managerId: true } })
    ).map((u) => [u.id, u.managerId]),
  );
  for (const p of people) {
    const userId = idByGuid.get(p.guid);
    if (!userId) continue;
    const managerGuid = p.managerDn ? guidByDn.get(normalizeDn(p.managerDn)) : undefined;
    const managerId = (managerGuid && idByGuid.get(managerGuid)) || null;
    if (current.get(userId) !== managerId) changes.push({ userId, managerId });
  }
  for (let i = 0; i < changes.length; i += BATCH) {
    const batch = changes.slice(i, i + BATCH);
    await mutate(systemActor(), async (tx) => {
      for (const c of batch) await tx.user.update({ where: { id: c.userId }, data: { managerId: c.managerId } });
      await audit(tx, { action: "ad.sync.managers", entityType: "user", after: { changed: batch.length } });
    });
    result.managersLinked += batch.length;
  }

  // ── 3. People no longer in AD → deactivated (never on an empty result)
  if (people.length > 0) {
    const gone = await db.user.findMany({
      where: { isActive: true, adObjectGuid: { not: null, notIn: [...idByGuid.keys()] } },
      select: { id: true, email: true },
    });
    if (gone.length) {
      await mutate(systemActor(), async (tx) => {
        await tx.user.updateMany({ where: { id: { in: gone.map((g) => g.id) } }, data: { isActive: false } });
        await tx.session.deleteMany({ where: { userId: { in: gone.map((g) => g.id) } } });
        await audit(tx, {
          action: "ad.sync.deactivate",
          entityType: "user",
          summary: `Deactivated ${gone.length} person(s) no longer in Active Directory`,
          after: { emails: gone.slice(0, 100).map((g) => g.email) },
        });
      });
      result.people.deactivated = gone.length;
    }
  } else {
    logger.warn("AD sync found nobody; skipping deactivation");
  }

  // ── 4. Registered AD groups' members (nested groups included)
  for (const g of registered) {
    const dn = groupDns.get(g.id);
    if (!dn) {
      result.groups.missing++;
      logger.warn({ group: g.name }, "AD sync: a registered group is no longer in AD");
      continue;
    }
    const key = normalizeDn(dn);
    const wanted = new Set(
      people
        .filter((p) => p.enabled && groupsOf.get(p.guid)?.has(key))
        .map((p) => idByGuid.get(p.guid))
        .filter((id): id is string => !!id),
    );
    const have = new Set(
      (await db.groupMember.findMany({ where: { groupId: g.id, source: "AD" }, select: { userId: true } })).map(
        (m) => m.userId,
      ),
    );
    const add = [...wanted].filter((id) => !have.has(id));
    const remove = [...have].filter((id) => !wanted.has(id));
    await mutate(systemActor(), async (tx) => {
      if (remove.length)
        await tx.groupMember.deleteMany({ where: { groupId: g.id, userId: { in: remove }, source: "AD" } });
      if (add.length)
        await tx.groupMember.createMany({
          data: add.map((userId) => ({ groupId: g.id, userId, source: "AD" as const })),
          skipDuplicates: true,
        });
      await tx.group.update({ where: { id: g.id }, data: { lastSyncedAt: now } });
      await audit(tx, {
        action: "ad.sync.group",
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
    where: { key: AD_SYNC_STATE },
    create: { key: AD_SYNC_STATE, value: { at: now.toISOString(), ...result } },
    update: { value: { at: now.toISOString(), ...result } },
  });
  logger.info({ result }, "AD directory sync complete");
  return result;
}
