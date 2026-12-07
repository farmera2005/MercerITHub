/** Environment for the app under test and the e2e seed (they must share AUTH_SECRET: TOTP secrets are encrypted with it). */
export const E2E_PORT = 3000;
export const OIDC_PORT = 4400;
export const GRAPH_PORT = 4500;
/** The AD stand-in (docker/dev/ad): LDAPS, and HTTP for its CA certificate. */
export const AD_PORT = 4636;
export const AD_HTTP_PORT = 4637;
/** The AI stand-in (docker/dev/ai): Anthropic and Voyage AI on one port. */
export const AI_PORT = 4740;
/** The NinjaOne stand-in (docker/dev/ninjaone); an Admin enters its address in Admin → NinjaOne. */
export const NINJAONE_PORT = 4800;
/** The Teams stand-in (docker/dev/teams): the Bot Framework, Teams' connector and a Teams client. */
export const TEAMS_PORT = 4900;
export const E2E_MAILBOX = "helpdesk@ithub.test";
/** The fake clamd (tests/fake-clamd.mjs); not 3310, so a real local ClamAV doesn't clash. */
export const CLAMD_PORT = 3311;
export const E2E_FILES_ROOT = ".data/e2e-files";
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;

export const E2E_ENV: Record<string, string> = {
  APP_URL: E2E_BASE_URL,
  ENTRA_TENANT_ID: "11111111-2222-4333-8444-555555555555",
  ENTRA_CLIENT_ID: "ithub-dev",
  ENTRA_CLIENT_SECRET: "ithub-dev-secret",
  OIDC_DISCOVERY_URL: `http://localhost:${OIDC_PORT}/.well-known/openid-configuration`,
  ENTRA_GRAPH_DISABLED: "true", // no directory sync in the tests
  // The help desk mailbox: the Graph mail stand-in (docker/dev/graph), read every 5 seconds.
  GRAPH_URL: `http://localhost:${GRAPH_PORT}`,
  ENTRA_LOGIN_URL: `http://localhost:${GRAPH_PORT}`,
  EMAIL_POLL_SECONDS: "5",
  // The AI providers: the stand-in (docker/dev/ai).
  AI_ANTHROPIC_URL: `http://localhost:${AI_PORT}`,
  AI_VOYAGE_URL: `http://localhost:${AI_PORT}`,
  // Teams and the Bot Framework: the stand-in (docker/dev/teams), trusted only through this.
  TEAMS_CLOUD_URL: `http://localhost:${TEAMS_PORT}`,
  AUTH_SECRET: "e2e-auth-secret-not-for-production-0123456789",
  APP_ENCRYPTION_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
  BREAKGLASS_ENABLED: "true",
  BREAKGLASS_ALLOWED_CIDRS: "127.0.0.1/32,::1/128",
  LOG_LEVEL: "warn",
  REDIS_URL: e2eRedisUrl(),
  CLAMAV_HOST: "127.0.0.1",
  CLAMAV_PORT: String(CLAMD_PORT),
  FILES_ROOT: E2E_FILES_ROOT,
  // Gotenberg (PDF): docker run -p 3100:3000 gotenberg/gotenberg:8 locally; a service in CI.
  GOTENBERG_URL: process.env.GOTENBERG_URL ?? "http://localhost:3100",
};

/** Redis database 1, so e2e jobs never reach a dev worker on database 0. */
export function e2eRedisUrl(): string {
  const url = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
  url.pathname = "/1";
  return url.toString();
}

export function e2eDatabaseUrl(): string {
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://ithub:ithub@localhost:5432/ithub");
  url.pathname = `${url.pathname.replace(/_e2e$/, "")}_e2e`;
  return url.toString();
}

export const BREAKGLASS_STATE_FILE = "tests/e2e/.state/breakglass.json";
