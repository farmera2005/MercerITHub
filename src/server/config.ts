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

/** true / false when set, undefined when not (so a default can depend on the data). */
const optionalBool = z
  .enum(["true", "false", "1", "0"])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === "true" || v === "1"));

const ConfigSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_NAME: z.string().default("Mercer Landmark IT Hub"),
  /**
   * The address people use. Normally set in the browser (Admin → Address and HTTPS, see
   * server/site.ts); when this is set it wins (development, the trial, tests).
   */
  APP_URL: z.url().optional(),
  /** Ports Caddy publishes, when not 80/443 (part of the address people use). */
  HTTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  HTTPS_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  /** Where the app writes Caddy's configuration (a volume Caddy watches). Unset: not behind our Caddy. */
  CADDY_CONFIG_DIR: z.string().optional(),
  CADDY_HOST: z.string().default("caddy"),
  /**
   * Where the app writes the Cloudflare Tunnel token for the connector container (decision 44), a
   * folder they share. Unset: IT Hub doesn't run the connector here (development, tests).
   */
  TUNNEL_DIR: z.string().optional(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  FILES_ROOT: z.string().default("./.data/files"),
  // Entra ID (OIDC)
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  OIDC_DISCOVERY_URL: z.url().optional(), // defaults to the Entra tenant's discovery URL
  ENTRA_GRAPH_DISABLED: bool, // turn off Graph (directory sync, group lookup), e.g. in tests
  // Where Graph and the token endpoint are: the Microsoft cloud, or the stand-ins in development
  // and tests (docker/dev/graph). Never set in production.
  GRAPH_URL: z.url().default("https://graph.microsoft.com"),
  ENTRA_LOGIN_URL: z.url().default("https://login.microsoftonline.com"),
  /**
   * The Teams stand-in (docker/dev/teams), in development and tests only: where the Bot Framework's
   * token keys, the bot's token endpoint and Teams' connector are. Unset: Microsoft's cloud.
   */
  TEAMS_CLOUD_URL: z.url().optional(),
  /** How often the worker reads the help desk mailbox (when email intake is on). */
  EMAIL_POLL_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  // Where the AI providers are: the real APIs, or the stand-ins in development and tests
  // (docker/dev/ai). Never set in production. Not ANTHROPIC_BASE_URL: the SDK would also read that
  // one by itself, so IT Hub always passes its own.
  AI_ANTHROPIC_URL: z.url().default("https://api.anthropic.com"),
  AI_VOYAGE_URL: z.url().default("https://api.voyageai.com"),
  // Break-glass admin. Normally decided in the app (an account exists, its allowed addresses are a
  // setting); these override it when set.
  BREAKGLASS_ENABLED: optionalBool,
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
