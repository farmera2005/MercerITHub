import "server-only";
import { readFileSync } from "node:fs";
import { z } from "zod";

/**
 * Reads a secret. In production, secrets are Docker secrets mounted at
 * /run/secrets/<name>; `<NAME>_FILE` can point elsewhere. Plain env vars are a
 * development fallback only.
 */
export function readSecret(name: string): string | undefined {
  const envName = name.toUpperCase();
  const file = process.env[`${envName}_FILE`] ?? `/run/secrets/${name}`;
  try {
    const value = readFileSync(/*turbopackIgnore: true*/ file, "utf8").trim();
    if (value) return value;
  } catch {
    // not mounted; fall through to env
  }
  const fromEnv = process.env[envName];
  return fromEnv && fromEnv.length > 0 ? fromEnv : undefined;
}

const csv = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

const bool = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

const ConfigSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_NAME: z.string().default("Mercer Landmark IT Hub"),
  APP_URL: z.url().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  FILES_ROOT: z.string().default("./.data/files"),
  // Entra ID (OIDC)
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  OIDC_DISCOVERY_URL: z.url().optional(), // defaults to the Entra tenant's discovery URL
  ENTRA_GRAPH_DISABLED: bool, // turn off Graph (directory sync, group lookup), e.g. in tests
  // Break-glass admin
  BREAKGLASS_ENABLED: bool,
  BREAKGLASS_ALLOWED_CIDRS: csv,
  // Internal services
  CLAMAV_HOST: z.string().default("localhost"),
  CLAMAV_PORT: z.coerce.number().int().default(3310),
  GOTENBERG_URL: z.url().default("http://localhost:3001"),
});

export type Config = z.infer<typeof ConfigSchema>;

let cached: Config | undefined;

export function config(): Config {
  if (!cached) {
    // Compose passes unset optional variables as empty strings; treat those as unset.
    const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v !== ""));
    const parsed = ConfigSchema.safeParse({
      ...env,
      DATABASE_URL: env.DATABASE_URL ?? buildDatabaseUrl(),
    });
    if (!parsed.success) {
      throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** In production the DB password is a Docker secret, so the URL is assembled here. */
function buildDatabaseUrl(): string | undefined {
  const password = readSecret("db_password");
  const host = process.env.DB_HOST;
  if (!password || !host) return undefined;
  const user = process.env.DB_USER ?? "ithub";
  const name = process.env.DB_NAME ?? "ithub";
  const port = process.env.DB_PORT ?? "5432";
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${name}`;
}

/** Test hook: forget the cached config. */
export function resetConfigForTests(): void {
  cached = undefined;
}

/**
 * Microsoft (Entra ID) sign-in can work: tenant, client id and a client secret are set.
 * A fresh install can run without it (break-glass only) until the app registration exists.
 */
export function entraConfigured(c: Config = config()): boolean {
  return !!(c.ENTRA_TENANT_ID && c.ENTRA_CLIENT_ID && readSecret("entra_client_secret"));
}
