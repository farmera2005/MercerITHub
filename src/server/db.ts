import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { config } from "./config";

function createClient() {
  const adapter = new PrismaPg({ connectionString: config().DATABASE_URL });
  return new PrismaClient({ adapter });
}

type Client = ReturnType<typeof createClient>;

// Reuse one client across hot reloads in development.
const globalForPrisma = globalThis as unknown as { __ithubPrisma?: Client };

export const db: Client = globalForPrisma.__ithubPrisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.__ithubPrisma = db;
}

/** A Prisma interactive-transaction client. Services that write take one of these. */
export type Tx = Parameters<Parameters<Client["$transaction"]>[0]>[0];
