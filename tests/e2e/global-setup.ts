import { execFileSync } from "node:child_process";
import "dotenv/config";
import pg from "pg";
import { E2E_ENV, e2eDatabaseUrl } from "./env";

/** Recreates the e2e database, applies migrations and runs the bootstrap + e2e seed. */
export default async function globalSetup() {
  const url = new URL(e2eDatabaseUrl());
  const name = url.pathname.slice(1);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${name}"`);
  await client.end();
  const env = { ...process.env, ...E2E_ENV, DATABASE_URL: url.toString() };
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], { env, stdio: "pipe" });
  execFileSync("pnpm", ["exec", "tsx", "--conditions=react-server", "tests/e2e/seed-e2e.ts"], {
    env,
    stdio: "inherit",
  });
}
