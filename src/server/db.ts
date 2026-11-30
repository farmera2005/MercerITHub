import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { config } from "./config";

function createClient() {
  const adapter = new PrismaPg({ connectionString: config().DATABASE_URL });
  return new PrismaClient({ adapter });
}

type Client = ReturnType<typeof createClient>;

// One client per process (and across hot reloads in development).
const globalForPrisma = globalThis as unknown as { __ithubPrisma?: Client };

function client(): Client {
  globalForPrisma.__ithubPrisma ??= createClient();
  return globalForPrisma.__ithubPrisma;
}

/**
 * The Prisma client, created on first use. Lazy so that importing a module (e.g. during
 * `next build`, which loads route modules without any database configuration) never
 * connects or reads config.
 */
export const db: Client = new Proxy({} as Client, {
  get(_target, prop) {
    const c = client();
    const value = Reflect.get(c, prop, c);
    return typeof value === "function" ? value.bind(c) : value;
  },
});

/** A Prisma interactive-transaction client. Services that write take one of these. */
export type Tx = Parameters<Parameters<Client["$transaction"]>[0]>[0];
