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
