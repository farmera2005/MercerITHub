/**
 * Idempotent production bootstrap, run by the `migrate` container after `prisma migrate deploy`.
 * Creates what the app needs to work in every environment (not demo data; that's db:seed):
 * SYSTEM users, default role permissions, divisions, seed shelves, built-in templates, and the
 * service desk's starting setup (PLAN.md §10.1 proposal I).
 */
import "dotenv/config";
import { SYSTEM_USERS } from "@/server/actor";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { recomputeResolvedPermissions } from "@/server/authz/resolved-permissions";
import { BUILTIN_TEMPLATES } from "@/features/docs/templates/builtins";
import {
  BUSINESS_HOURS,
  CALENDARS,
  CATEGORIES,
  PRIORITY_MATRIX,
  SERVICE_DESK_GROUP,
  SERVICES,
  SLA_POLICIES,
  TIME_ZONE,
} from "@/features/tickets/defaults";
import type { Level } from "@/generated/prisma/enums";
import { CATALOG } from "@/features/tickets/catalog/defaults";
import { seedCatalog } from "@/features/tickets/service/catalog";
import type { Role } from "@/generated/prisma/enums";
import { isMainScript } from "./lib/is-main";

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
  await ensurePriorityMatrix();
  await seedServiceDeskOnce();
  await seedCatalogOnce();
  // Keep resolved permissions complete after every deploy (e.g. new role defaults).
  await recomputeResolvedPermissions(db);
}

/** Every impact × urgency pair has a priority (Admins may change them, never remove them). */
async function ensurePriorityMatrix(): Promise<void> {
  for (const [impact, row] of Object.entries(PRIORITY_MATRIX)) {
    for (const [urgency, priority] of Object.entries(row)) {
      await db.priorityRule.upsert({
        where: { impact_urgency: { impact: impact as Level, urgency: urgency as Level } },
        create: { impact: impact as Level, urgency: urgency as Level, priority },
        update: {},
      });
    }
  }
}

/**
 * The service desk's starting setup, on first install (or the first deploy with Phase 2) only:
 * calendars, SLA policies, services, categories and the Service Desk group. Later edits and
 * deletions by Admins are respected.
 */
async function seedServiceDeskOnce(): Promise<void> {
  const key = "bootstrap.servicedesk";
  if (await db.systemState.findUnique({ where: { key } })) return;
  await db.$transaction(async (tx) => {
    const business = await tx.calendar.upsert({
      where: { name: CALENDARS.business.name },
      create: {
        ...CALENDARS.business,
        timezone: TIME_ZONE,
        hours: {
          create: BUSINESS_HOURS.weekdays.map((weekday) => ({
            weekday,
            startMinute: BUSINESS_HOURS.startMinute,
            endMinute: BUSINESS_HOURS.endMinute,
          })),
        },
      },
      update: {},
    });
    const allDay = await tx.calendar.upsert({
      where: { name: CALENDARS.allDay.name },
      create: { ...CALENDARS.allDay, timezone: TIME_ZONE, is24x7: true },
      update: {},
    });
    if ((await tx.slaPolicy.count()) === 0) {
      await tx.slaPolicy.createMany({
        data: SLA_POLICIES.map(({ calendar, ...p }) => ({
          ...p,
          calendarId: calendar === "allDay" ? allDay.id : business.id,
        })),
      });
    }
    for (const [i, svc] of SERVICES.entries()) {
      await tx.service.upsert({ where: { name: svc.name }, create: { ...svc, sortOrder: i }, update: {} });
    }
    if ((await tx.category.count()) === 0) {
      for (const [i, c] of CATEGORIES.entries()) {
        const parent = await tx.category.create({
          data: { name: c.name, sortOrder: i, appliesTo: ["INCIDENT", "SERVICE_REQUEST"] },
        });
        for (const [j, child] of c.children.entries()) {
          await tx.category.create({
            data: { name: child, parentId: parent.id, sortOrder: j, appliesTo: ["INCIDENT", "SERVICE_REQUEST"] },
          });
        }
      }
    }
    if (!(await tx.group.findFirst({ where: { name: SERVICE_DESK_GROUP.name, source: "MANUAL" } }))) {
      await tx.group.create({ data: { ...SERVICE_DESK_GROUP, source: "MANUAL", isAssignmentGroup: true } });
    }
    await tx.systemState.create({ data: { key, value: { at: new Date().toISOString() } } });
  });
}

/** The seven catalog items (proposal I), once; Admins' edits and removals are respected. */
async function seedCatalogOnce(): Promise<void> {
  const key = "bootstrap.catalog";
  if (await db.systemState.findUnique({ where: { key } })) return;
  await db.$transaction(async (tx) => {
    await seedCatalog(tx, CATALOG);
    await tx.systemState.create({ data: { key, value: { at: new Date().toISOString() } } });
  });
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
if (isMainScript("bootstrap")) {
  bootstrap()
    // The guides to IT Hub itself (every install; the tests' bootstrap() leaves them out). Optional
    // content: if adding them fails, IT Hub still starts, and the next deploy tries again.
    .then(() =>
      import("./lib/guides")
        .then((g) => g.seedGuidesOnce())
        .catch((err: unknown) => logger.warn({ err }, "couldn't add the IT Hub guides; starting without them")),
    )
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
