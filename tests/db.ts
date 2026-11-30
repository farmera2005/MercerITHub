import { db } from "@/server/db";

/** Empties every application table (keeps the migrations table). Call in beforeEach. */
export async function resetDb(): Promise<void> {
  const rows = await db.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (rows.length === 0) return;
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(", ");
  await db.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}

/** Inserts the SYSTEM users actors refer to (audit_events.actor_id has a foreign key). */
export async function ensureSystemUsers(): Promise<void> {
  const { SYSTEM_USERS } = await import("@/server/actor");
  for (const u of Object.values(SYSTEM_USERS)) {
    await db.user.upsert({
      where: { id: u.id },
      create: { id: u.id, name: u.name, email: u.email, kind: "SYSTEM" },
      update: {},
    });
  }
}
