import "dotenv/config";
import { readFileSync } from "node:fs";
import { defineConfig } from "prisma/config";

/** DATABASE_URL in dev/CI; in containers it's assembled from DB_* env vars and the db_password secret. */
function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const host = process.env.DB_HOST;
  let password: string | undefined;
  try {
    password = readFileSync(process.env.DB_PASSWORD_FILE ?? "/run/secrets/db_password", "utf8").trim();
  } catch {
    password = process.env.DB_PASSWORD;
  }
  if (!host || !password) {
    // `prisma generate` doesn't need a database; give it a placeholder.
    return "postgresql://placeholder:placeholder@localhost:5432/placeholder";
  }
  const user = process.env.DB_USER ?? "ithub";
  const name = process.env.DB_NAME ?? "ithub";
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${process.env.DB_PORT ?? "5432"}/${name}`;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx --conditions=react-server scripts/seed.ts",
  },
  datasource: {
    url: databaseUrl(),
  },
});
