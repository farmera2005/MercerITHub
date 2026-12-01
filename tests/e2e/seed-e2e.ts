/** Seed for the e2e database: bootstrap data, one registered Entra group, a break-glass admin. */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { provisionBreakGlass } from "@/features/admin/breakglass";
import { db } from "@/server/db";
import { USERS } from "../../docker/dev/oidc/users.mjs";
import { bootstrap } from "../../scripts/bootstrap";
import { BREAKGLASS_STATE_FILE } from "./env";

export const SECURITY_GROUP_OID = "c0000000-0000-4000-8000-000000000001";
export const BREAKGLASS_PASSWORD = "e2e-Break-Glass-Password-1!";

async function main() {
  await bootstrap();

  // "Sam Security" exists before first sign-in (as after a directory sync) and is in IT-Security,
  // so sign-in must link the Entra account to this existing user by email.
  const sam = USERS["secagent@ithub.test"];
  const samUser = await db.user.create({
    data: { name: sam.name, email: "secagent@ithub.test", emailVerified: true, kind: "ENTRA", entraObjectId: sam.oid },
  });
  const group = await db.group.create({
    data: { name: "IT-Security", source: "ENTRA", entraObjectId: SECURITY_GROUP_OID },
  });
  await db.groupMember.create({ data: { groupId: group.id, userId: samUser.id, source: "ENTRA" } });

  // The other specs expect admins to land on the home page; setup-wizard.spec.ts reopens the wizard.
  await db.systemState.create({ data: { key: "setup", value: { completedAt: new Date().toISOString(), steps: {} } } });
  await db.systemState.create({ data: { key: "install.owner", value: { seeded: true } } }); // no first-visit page
  const creds = await provisionBreakGlass("breakglass", { password: BREAKGLASS_PASSWORD });
  mkdirSync(dirname(BREAKGLASS_STATE_FILE), { recursive: true });
  writeFileSync(
    BREAKGLASS_STATE_FILE,
    JSON.stringify({ username: creds.username, password: creds.password, totpSecret: creds.totpSecret }),
  );
}

main()
  .then(() => db.$disconnect())
  .catch(async (err) => {
    console.error(err);
    await db.$disconnect();
    process.exit(1);
  });
