import "server-only";
import { buildSiteMatcher } from "@/features/integrations/entra/sync";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db, type Tx } from "@/server/db";
import { ConflictError, NotFoundError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import { SetSiteActiveInput, SiteInput } from "./schemas";

/** Sites (decision 11): maintained by Admins; Entra office locations map people to them. */
export async function listSites() {
  return db.site.findMany({
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    include: { division: { select: { id: true, name: true } }, _count: { select: { users: true } } },
  });
}

/** Sites in the shape the Sites editor shows. */
export async function listSiteRows() {
  return (await listSites()).map((s) => ({
    id: s.id,
    name: s.name,
    code: s.code,
    address: s.address,
    isActive: s.isActive,
    officeLocationAliases: s.officeLocationAliases,
    division: s.division,
    people: s._count.users,
  }));
}

export async function listDivisions() {
  return db.division.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
}

/**
 * Office locations synced from Entra that no active site covers yet, most common first.
 * Empty until the first directory sync.
 */
export async function unmappedOfficeLocations(limit = 30): Promise<Array<{ location: string; people: number }>> {
  const rows = await db.$queryRaw<Array<{ location: string; people: bigint }>>`
    SELECT u.office_location AS location, count(*) AS people
    FROM users u
    WHERE u.office_location IS NOT NULL AND btrim(u.office_location) <> '' AND u.is_active
      AND NOT EXISTS (
        SELECT 1 FROM sites s
        WHERE s.is_active
          AND lower(btrim(u.office_location)) IN (
            SELECT lower(btrim(a)) FROM unnest(s.office_location_aliases || ARRAY[s.name]) AS a))
    GROUP BY u.office_location
    ORDER BY count(*) DESC, u.office_location
    LIMIT ${limit}`;
  return rows.map((r) => ({ location: r.location, people: Number(r.people) }));
}

/** Points users at the site their office location now matches (the nightly sync does the same). */
async function remapUsers(tx: Tx): Promise<number> {
  const siteOf = buildSiteMatcher(await tx.site.findMany({ where: { isActive: true } }));
  const users = await tx.user.findMany({
    where: { officeLocation: { not: null } },
    select: { id: true, officeLocation: true, siteId: true },
  });
  let moved = 0;
  for (const u of users) {
    const siteId = siteOf(u.officeLocation);
    if (siteId !== u.siteId) {
      await tx.user.update({ where: { id: u.id }, data: { siteId } });
      moved++;
    }
  }
  return moved;
}

function uniqueAliases(aliases: string[], name: string): string[] {
  const seen = new Set([name.toLowerCase()]);
  return aliases.filter((a) => {
    const k = a.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export async function saveSite(actor: Actor, raw: SiteInput) {
  const input = SiteInput.parse(raw);
  const data = {
    name: input.name,
    code: input.code ?? null,
    divisionId: input.divisionId ?? null,
    address: input.address ?? null,
    officeLocationAliases: uniqueAliases(input.officeLocationAliases, input.name),
  };
  try {
    return await mutate(actor, async (tx) => {
      const before = input.id ? await tx.site.findUnique({ where: { id: input.id } }) : null;
      if (input.id && !before) throw new NotFoundError("Site not found.");
      const site = before ? await tx.site.update({ where: { id: before.id }, data }) : await tx.site.create({ data });
      await audit(tx, {
        action: before ? "site.update" : "site.create",
        entityType: "site",
        entityId: site.id,
        summary: `${before ? "Updated" : "Added"} site ${site.name}`,
        before: before ?? undefined,
        after: site,
      });
      await remapUsers(tx);
      return site;
    });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      throw new ConflictError("Another site already has that name or code.");
    }
    throw err;
  }
}

export async function setSiteActive(actor: Actor, raw: { siteId: string; isActive: boolean }) {
  const input = SetSiteActiveInput.parse(raw);
  await mutate(actor, async (tx) => {
    const site = await tx.site.findUnique({ where: { id: input.siteId } });
    if (!site) throw new NotFoundError("Site not found.");
    if (site.isActive === input.isActive) return unchanged();
    await tx.site.update({ where: { id: site.id }, data: { isActive: input.isActive } });
    await audit(tx, {
      action: input.isActive ? "site.reactivate" : "site.deactivate",
      entityType: "site",
      entityId: site.id,
      summary: `${input.isActive ? "Reactivated" : "Deactivated"} site ${site.name}`,
    });
    await remapUsers(tx);
  });
}
