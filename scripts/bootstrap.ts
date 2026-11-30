/**
 * Idempotent production bootstrap, run by the `migrate` container after `prisma migrate deploy`.
 * Creates what the app needs to work in every environment (not demo data; that's db:seed):
 * SYSTEM users, default role permissions, and divisions.
 * Later sections add seed shelves (§7.5) and built-in templates (§7.6).
 */
import "dotenv/config";
import { SYSTEM_USERS } from "@/server/actor";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { recomputeResolvedPermissions } from "@/server/authz/resolved-permissions";
import { BUILTIN_TEMPLATES } from "@/features/docs/templates/builtins";
import type { Role } from "@/generated/prisma/enums";

/** Default docs permissions per role (PLAN.md §5.2). Only inserted if missing; Admins may change them. */
export const DEFAULT_ROLE_DOC_PERMISSIONS: Record<
  Role,
  { canView: boolean; canCreate: boolean; canUpdate: boolean; canDelete: boolean }
> = {
  REQUESTER: { canView: false, canCreate: false, canUpdate: false, canDelete: false },
  AGENT: { canView: true, canCreate: true, canUpdate: true, canDelete: false },
  APPROVER: { canView: false, canCreate: false, canUpdate: false, canDelete: false },
  KNOWLEDGE_MANAGER: { canView: true, canCreate: true, canUpdate: true, canDelete: true },
  ADMIN: { canView: true, canCreate: true, canUpdate: true, canDelete: true },
};

export const DIVISIONS = ["Grain", "Agronomy", "Feed", "Energy", "Corporate"] as const;

/** Spec: seed shelves. Employee Help is visible to all staff (Requester view). */
export const SEED_SHELVES = [
  {
    slug: "infrastructure",
    name: "Infrastructure",
    description: "Servers, virtualization, storage, backups and core services.",
  },
  { slug: "network", name: "Network", description: "WAN, LAN, Wi-Fi, firewalls, VPN and site connectivity." },
  {
    slug: "applications",
    name: "Applications",
    description: "Line-of-business systems: AgVantage, Microsoft 365, site systems.",
  },
  {
    slug: "security",
    name: "Security",
    description: "Security policies, identity, endpoint protection and incident response.",
  },
  {
    slug: "runbooks-and-dr",
    name: "Runbooks & DR",
    description: "Step-by-step runbooks and disaster recovery procedures.",
  },
  {
    slug: "vendors-and-contracts",
    name: "Vendors & Contracts",
    description: "Vendor profiles, support contacts, contracts and renewals.",
  },
  { slug: "employee-help", name: "Employee Help", description: "How-to guides for everyone at Mercer Landmark." },
] as const;

export async function bootstrap(): Promise<void> {
  for (const u of Object.values(SYSTEM_USERS)) {
    await db.user.upsert({
      where: { id: u.id },
      create: { id: u.id, name: u.name, email: u.email, kind: "SYSTEM" },
      update: {},
    });
  }
  for (const [role, perms] of Object.entries(DEFAULT_ROLE_DOC_PERMISSIONS)) {
    await db.roleDocPermission.upsert({
      where: { role: role as Role },
      create: { role: role as Role, ...perms },
      update: {},
    });
  }
  for (const [i, name] of DIVISIONS.entries()) {
    await db.division.upsert({ where: { name }, create: { name, sortOrder: i }, update: {} });
  }
  await seedShelvesOnce();
  await seedTemplatesOnce();
  // Keep resolved permissions complete after every deploy (e.g. new role defaults).
  await recomputeResolvedPermissions(db);
}

/** Seeds the five built-in page templates once; Knowledge Managers may edit or deactivate them. */
async function seedTemplatesOnce(): Promise<void> {
  if (await db.pageTemplate.count({ where: { isBuiltIn: true } })) return;
  for (const [i, t] of BUILTIN_TEMPLATES.entries()) {
    await db.pageTemplate.create({
      data: {
        name: t.name,
        description: t.description,
        kind: t.kind,
        contentJson: t.content as object,
        isBuiltIn: true,
        sortOrder: i,
      },
    });
  }
}

/** Creates the seed shelves on first install only; later deletions by admins are respected. */
async function seedShelvesOnce(): Promise<void> {
  const done = await db.systemState.findUnique({ where: { key: "bootstrap.seed_shelves" } });
  if (done) return;
  if ((await db.shelf.count()) === 0) {
    for (const [i, s] of SEED_SHELVES.entries()) {
      const shelf = await db.shelf.create({ data: { ...s, sortOrder: i } });
      if (s.slug === "employee-help") {
        const grants: Array<{ role: Role; v: boolean; c: boolean; u: boolean; d: boolean }> = [
          { role: "REQUESTER", v: true, c: false, u: false, d: false },
          { role: "AGENT", v: true, c: true, u: true, d: false },
          { role: "KNOWLEDGE_MANAGER", v: true, c: true, u: true, d: true },
          { role: "ADMIN", v: true, c: true, u: true, d: true },
        ];
        await db.permissionOverride.createMany({
          data: grants.map((g) => ({
            entityType: "SHELF" as const,
            shelfId: shelf.id,
            principalType: "ROLE" as const,
            role: g.role,
            canView: g.v,
            canCreate: g.c,
            canUpdate: g.u,
            canDelete: g.d,
          })),
        });
      }
    }
  }
  await db.systemState.create({ data: { key: "bootstrap.seed_shelves", value: { at: new Date().toISOString() } } });
}

// Run when executed directly (not when imported by tests or the seed script).
const invokedDirectly = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("bootstrap.mjs");
if (invokedDirectly) {
  bootstrap()
    .then(async () => {
      logger.info("bootstrap complete");
      await db.$disconnect();
    })
    .catch(async (err) => {
      logger.fatal({ err }, "bootstrap failed");
      await db.$disconnect();
      process.exit(1);
    });
}
