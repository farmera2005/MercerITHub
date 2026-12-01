import "server-only";
import { config, entraConfigured, type Config } from "./config";

/** Entra's (or the dev stand-in's) OpenID metadata. Microsoft sign-in can't start without it. */
export function entraDiscoveryUrl(c: Config = config()): string {
  return (
    c.OIDC_DISCOVERY_URL ??
    `https://login.microsoftonline.com/${c.ENTRA_TENANT_ID}/v2.0/.well-known/openid-configuration`
  );
}

/** Node reports every network failure as "fetch failed"; the reason is in `cause.code`. */
export function describeFetchError(err: unknown): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } } | undefined;
  if (e?.name === "TimeoutError" || e?.name === "AbortError") {
    return "no answer within 4 seconds. Check the firewall's outbound rules for this server.";
  }
  const code = e?.cause?.code ?? "";
  if (/CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)/.test(code)) {
    return `the certificate isn't trusted (${code}). If the firewall inspects TLS, run the installer again and give it the firewall's CA certificate.`;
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
export async function checkEntraDiscovery(c: Config = config(), fetchImpl: typeof fetch = fetch): Promise<EntraCheck> {
  if (!entraConfigured(c)) return { status: "ok", detail: "not set up (break-glass only)" };
  const url = entraDiscoveryUrl(c);
  const host = new URL(url).host;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(4_000) });
    if (!res.ok) {
      const hint = res.status === 400 || res.status === 404 ? " Check ENTRA_TENANT_ID." : "";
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
