/** Environment for the app under test and the e2e seed (they must share AUTH_SECRET: TOTP secrets are encrypted with it). */
export const E2E_PORT = 3000;
export const OIDC_PORT = 4400;
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;

export const E2E_ENV: Record<string, string> = {
  APP_URL: E2E_BASE_URL,
  ENTRA_TENANT_ID: "11111111-2222-4333-8444-555555555555",
  ENTRA_CLIENT_ID: "ithub-dev",
  ENTRA_CLIENT_SECRET: "ithub-dev-secret",
  OIDC_DISCOVERY_URL: `http://localhost:${OIDC_PORT}/.well-known/openid-configuration`,
  ENTRA_GRAPH_DISABLED: "true", // the stand-in has no Graph API
  AUTH_SECRET: "e2e-auth-secret-not-for-production-0123456789",
  APP_ENCRYPTION_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
  BREAKGLASS_ENABLED: "true",
  BREAKGLASS_ALLOWED_CIDRS: "127.0.0.1/32,::1/128",
  LOG_LEVEL: "warn",
};

export function e2eDatabaseUrl(): string {
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://ithub:ithub@localhost:5432/ithub");
  url.pathname = `${url.pathname.replace(/_e2e$/, "")}_e2e`;
  return url.toString();
}

export const BREAKGLASS_STATE_FILE = "tests/e2e/.state/breakglass.json";
