import "server-only";
import { config, type Config } from "./config";
import { db } from "./db";

export type TlsMode = "none" | "cloudflare" | "custom" | "internal";

/** The site's address and HTTPS, as set in the browser (Admin → Address and HTTPS). */
export interface SiteSettings {
  host: string; // "" until it's set
  tls: TlsMode;
  acmeEmail: string;
  /** The address people use, e.g. https://ithub.example.com. Undefined until there is one. */
  url?: string;
  /** "server": APP_URL in .env decides (development, the trial, tests); the settings don't apply. */
  source: "server" | "app" | "none";
}

const TTL_MS = 5_000; // short: route handlers and pages are separate module instances (see entra.ts)
let cached: { value: SiteSettings; at: number } | undefined;

/** The address for a host and HTTPS choice, with the published port when it isn't the default. */
export function siteUrl(host: string, tls: TlsMode, c: Config = config()): string {
  const https = tls !== "none";
  const port = https ? c.HTTPS_PORT : c.HTTP_PORT;
  const defaultPort = https ? 443 : 80;
  return `${https ? "https" : "http"}://${host}${port && port !== defaultPort ? `:${port}` : ""}`;
}

export async function loadSiteSettings(c: Config = config()): Promise<SiteSettings> {
  // APP_URL in .env decides; the settings don't apply, so there's nothing to read.
  if (c.APP_URL) return { host: "", tls: "none", acmeEmail: "", url: c.APP_URL.replace(/\/$/, ""), source: "server" };
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  const rows = await db.setting.findMany({ where: { key: { in: ["site.host", "site.tls", "site.acmeEmail"] } } });
  const get = (key: string) => rows.find((r) => r.key === key)?.value;
  const host = typeof get("site.host") === "string" ? (get("site.host") as string) : "";
  const tlsRaw = get("site.tls");
  const tls: TlsMode = ["cloudflare", "custom", "internal"].includes(tlsRaw as string) ? (tlsRaw as TlsMode) : "none";
  const acmeEmail = typeof get("site.acmeEmail") === "string" ? (get("site.acmeEmail") as string) : "";
  let value: SiteSettings;
  if (host) value = { host, tls, acmeEmail, url: siteUrl(host, tls, c), source: "app" };
  // Development without APP_URL: the dev server's own address.
  else if (c.NODE_ENV !== "production") value = { host, tls, acmeEmail, url: "http://localhost:3000", source: "none" };
  else value = { host, tls, acmeEmail, source: "none" };
  cached = { value, at: Date.now() };
  return value;
}

export function invalidateSiteSettings(): void {
  cached = undefined;
}

/** The address people use, or undefined on a fresh install (any address works until one is set). */
export async function appUrl(): Promise<string | undefined> {
  return (await loadSiteSettings()).url;
}

/** The origin a request came in on, as the browser sees it (Caddy sets X-Forwarded-Proto). */
export function requestOrigin(headers: Headers): string | undefined {
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  if (!host) return undefined;
  const proto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "http";
  return `${proto}://${host}`;
}

/** The address to put in links: the site's own, else the one this request used. */
export async function baseUrlFor(headers?: Headers): Promise<string> {
  return (await appUrl()) ?? (headers ? requestOrigin(headers) : undefined) ?? "";
}
