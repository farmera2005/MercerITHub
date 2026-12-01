import "server-only";
import { config, type Config } from "./config";
import { db } from "./db";
import { resolveSecret, type SecretSource } from "./stored-secrets";

/** Where a Microsoft sign-in value comes from: the installer (.env / secret file), the app, or nowhere. */
export interface EntraSettings {
  tenantId?: string;
  clientId?: string;
  clientSecret?: string;
  source: { tenantId: SecretSource; clientId: SecretSource; clientSecret: SecretSource };
}

export const NO_ENTRA: EntraSettings = {
  source: { tenantId: "none", clientId: "none", clientSecret: "none" },
};

/**
 * Short on purpose: Next.js loads route handlers (/api/auth, /api/health/deep) and pages as
 * separate module instances, and the worker is another process, so invalidateEntraSettings()
 * after a save only reaches the instance that saved. Everyone else sees it within this time.
 */
const TTL_MS = 5_000;
let cached: { value: EntraSettings; at: number } | undefined;

/** The wizard's values, read straight from the table (not through getSetting's 30 s cache). */
async function appValues(): Promise<{ tenantId: string; clientId: string }> {
  const rows = await db.setting.findMany({ where: { key: { in: ["entra.tenantId", "entra.clientId"] } } });
  const value = (key: string) => {
    const v = rows.find((r) => r.key === key)?.value;
    return typeof v === "string" ? v : "";
  };
  return { tenantId: value("entra.tenantId"), clientId: value("entra.clientId") };
}

/**
 * The Microsoft sign-in settings in effect. Values set on the server by the installer win;
 * otherwise the ones entered in the setup wizard (decision 24). Cached for a few seconds.
 */
export async function loadEntraSettings(c: Config = config()): Promise<EntraSettings> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  const [app, secret] = await Promise.all([
    c.ENTRA_TENANT_ID && c.ENTRA_CLIENT_ID ? Promise.resolve({ tenantId: "", clientId: "" }) : appValues(),
    resolveSecret("entra_client_secret"),
  ]);
  const tenant = c.ENTRA_TENANT_ID || app.tenantId;
  const client = c.ENTRA_CLIENT_ID || app.clientId;
  const value: EntraSettings = {
    tenantId: tenant || undefined,
    clientId: client || undefined,
    clientSecret: secret.value,
    source: {
      tenantId: c.ENTRA_TENANT_ID ? "server" : tenant ? "app" : "none",
      clientId: c.ENTRA_CLIENT_ID ? "server" : client ? "app" : "none",
      clientSecret: secret.source,
    },
  };
  cached = { value, at: Date.now() };
  return value;
}

export function invalidateEntraSettings(): void {
  cached = undefined;
}

/** All three values are there, so Microsoft sign-in can be offered. */
export function entraReady(s: EntraSettings): s is EntraSettings & Required<Omit<EntraSettings, "source">> {
  return !!(s.tenantId && s.clientId && s.clientSecret);
}

/** Entra's (or the dev stand-in's) OpenID metadata. Microsoft sign-in can't start without it. */
export function entraDiscoveryUrl(tenantId: string | undefined, c: Config = config()): string {
  return c.OIDC_DISCOVERY_URL ?? `https://login.microsoftonline.com/${tenantId}/v2.0/.well-known/openid-configuration`;
}

/** Node reports every network failure as "fetch failed"; the reason is in `cause.code`. */
export function describeFetchError(err: unknown): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } } | undefined;
  if (e?.name === "TimeoutError" || e?.name === "AbortError") {
    return "no answer within 4 seconds. Check the firewall's outbound rules for this server.";
  }
  const code = e?.cause?.code ?? "";
  if (/CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)/.test(code)) {
    // IT Hub trusts only the public CAs (decision 26): an inspecting firewall must leave Microsoft alone.
    return `the certificate isn't trusted (${code}): the firewall inspects HTTPS to Microsoft. Exempt login.microsoftonline.com and graph.microsoft.com from SSL inspection on the firewall.`;
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return `the name doesn't resolve (${code}). Check DNS on the server.`;
  if (["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"].includes(code)) {
    return `can't connect (${code}). Check the firewall's outbound rules for this server.`;
  }
  return e?.cause?.message ?? e?.message ?? String(err);
}

export interface EntraCheck {
  status: "ok" | "down";
  detail?: string;
}

/**
 * Can this server fetch the sign-in metadata? Better Auth needs it to start Microsoft sign-in
 * (it retries on each attempt), so while this fails the sign-in button can't work.
 */
export async function checkEntraDiscovery(
  settings?: EntraSettings,
  fetchImpl: typeof fetch = fetch,
  c: Config = config(),
): Promise<EntraCheck> {
  const s = settings ?? (await loadEntraSettings(c));
  if (!entraReady(s)) return { status: "ok", detail: "not set up (break-glass only)" };
  const url = entraDiscoveryUrl(s.tenantId, c);
  const host = new URL(url).host;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(4_000) });
    if (!res.ok) {
      const hint = res.status === 400 || res.status === 404 ? " Check the tenant ID." : "";
      return { status: "down", detail: `${host} answered HTTP ${res.status}.${hint}` };
    }
    const doc = (await res.json()) as Record<string, unknown>;
    if (![doc.authorization_endpoint, doc.token_endpoint, doc.jwks_uri].every((v) => typeof v === "string")) {
      return { status: "down", detail: `${host} returned metadata without the sign-in endpoints.` };
    }
    return { status: "ok" };
  } catch (err) {
    return { status: "down", detail: `${host}: ${describeFetchError(err)}` };
  }
}
