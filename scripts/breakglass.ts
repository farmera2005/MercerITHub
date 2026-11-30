/**
 * Break-glass admin management (decision 8). Run on the server:
 *   docker compose run --rm migrate node dist/scripts/breakglass.mjs create  breakglass
 *   docker compose run --rm migrate node dist/scripts/breakglass.mjs rotate  breakglass
 *   docker compose run --rm migrate node dist/scripts/breakglass.mjs disable breakglass
 * In development: pnpm breakglass create breakglass
 *
 * create/rotate print the password, TOTP secret and backup codes ONCE. Store them in the
 * password vault and enrol the TOTP secret in an authenticator app kept with the vault.
 */
import "dotenv/config";
import { disableBreakGlass, provisionBreakGlass } from "@/features/admin/breakglass";
import { db } from "@/server/db";

async function main() {
  const [command, username] = process.argv.slice(2);
  if (!command || !username || !["create", "rotate", "disable"].includes(command)) {
    console.error("usage: breakglass <create|rotate|disable> <username>");
    process.exit(2);
  }
  if (command === "disable") {
    await disableBreakGlass(username);
    console.log(`Break-glass account "${username}" disabled; its sessions were revoked.`);
    return;
  }
  const creds = await provisionBreakGlass(username);
  console.log(
    [
      "",
      `Break-glass account "${creds.username}" is ready. This is shown ONCE; store it in the password vault.`,
      "",
      `  Username:     ${creds.username}`,
      `  Password:     ${creds.password}`,
      `  TOTP secret:  ${creds.totpSecret}`,
      `  TOTP URI:     ${creds.totpURI}`,
      `  Backup codes: ${creds.backupCodes.join("  ")}`,
      "",
      "Sign-in also requires BREAKGLASS_ENABLED=true and a client IP in BREAKGLASS_ALLOWED_CIDRS.",
      "",
    ].join("\n"),
  );
}

main()
  .then(() => db.$disconnect())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await db.$disconnect();
    process.exit(1);
  });
