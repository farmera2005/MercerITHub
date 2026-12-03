import "server-only";
import { config, type Config } from "./config";
import { db } from "./db";

export type TlsMode = "none" | "custom" | "internal";

/** The site's address and HTTPS, as set in the browser (Admin → Address and HTTPS). */
export interface SiteSettings {
  host: string; // "" until it's set
  tls: TlsMode;
  /** The address people use, e.g. https://ithub.example.com. Undefined until there is one. */
  url?: string;
  /**
   * The address is enforced: sign-in, cookies and the origin check use only it (and the internet
   * address). True once the setup wizard is finished. During setup it's only planned, so the
   * admin's session survives saving an HTTPS address and any address works (decision 25).
   */
  enforced: boolean;
  /** "server": APP_URL in .env decides (development, the trial, tests); the settings don't apply. */
  source: "server" | "app" | "none";
  /**
   * The internet address through the Cloudflare Tunnel (Admin → Remote access, decision 44), while
   * the tunnel is on. Always HTTPS (Cloudflare serves it). May be the same as `url`.
   */
  internetUrl?: string;
  /** The address for links in emails and notifications: the internet one if so chosen. */
  linkUrl?: string;
  /**
   * Where Microsoft sign-in happens: the internet address once remote access works (a visit has
   * come through it), as Cloudflare serves it over HTTPS; until then, and without it, `url`.
   */
  microsoftUrl?: string;
}

/** Where the last visit through the Cloudflare Tunnel is noted (features/admin/tunnel-visits.ts). */
export const TUNNEL_VISIT_KEY = "tunnel.lastSeen";

const TTL_MS = 5_000; // short: route handlers and pages are separate module instances (see entra.ts)
let cached: { value: SiteSettings; at: number; appUrl?: string } | undefined;

const KEYS = ["site.host", "site.tls", "tunnel.enabled", "tunnel.host", "tunnel.linksUseInternet"];

/** The address for a host and HTTPS choice, with the published port when it isn't the default. */
export function siteUrl(host: string, tls: TlsMode, c: Config = config()): string {
  const https = tls !== "none";
  const port = https ? c.HTTPS_PORT : c.HTTP_PORT;
  const defaultPort = https ? 443 : 80;
  return `${https ? "https" : "http"}://${host}${port && port !== defaultPort ? `:${port}` : ""}`;
}

export async function loadSiteSettings(c: Config = config()): Promise<SiteSettings> {
  if (cached && Date.now() - cached.at < TTL_MS && cached.appUrl === c.APP_URL) return cached.value;
  const [rows, states] = await Promise.all([
    db.setting.findMany({ where: { key: { in: KEYS } } }),
    db.systemState.findMany({ where: { key: { in: ["setup", TUNNEL_VISIT_KEY] } } }),
  ]);
  const setup = states.find((r) => r.key === "setup");
  const get = (key: string) => rows.find((r) => r.key === key)?.value;
  const tunnelHost = typeof get("tunnel.host") === "string" ? (get("tunnel.host") as string) : "";
  const internetUrl = get("tunnel.enabled") === true && tunnelHost ? `https://${tunnelHost}` : undefined;
  const linksUseInternet = get("tunnel.linksUseInternet") !== false;
  // The tunnel's last visit (Admin → Remote access) was at this address: it works.
  const seenHost = (states.find((r) => r.key === TUNNEL_VISIT_KEY)?.value as { host?: string } | null)?.host;
  const internetWorks = !!internetUrl && seenHost?.toLowerCase() === tunnelHost.toLowerCase();
  const withLinks = (v: Omit<SiteSettings, "internetUrl" | "linkUrl" | "microsoftUrl">): SiteSettings => ({
    ...v,
    internetUrl,
    linkUrl: (linksUseInternet && internetUrl) || v.url,
    microsoftUrl: (internetWorks && internetUrl) || v.url,
  });

  let value: SiteSettings;
  // APP_URL in .env decides; the address settings don't apply.
  if (c.APP_URL) {
    value = withLinks({ host: "", tls: "none", url: c.APP_URL.replace(/\/$/, ""), enforced: true, source: "server" });
  } else {
    const finished = !!(setup?.value as { completedAt?: string } | null)?.completedAt;
    const host = typeof get("site.host") === "string" ? (get("site.host") as string) : "";
    const tlsRaw = get("site.tls");
    const tls: TlsMode = ["custom", "internal"].includes(tlsRaw as string) ? (tlsRaw as TlsMode) : "none";
    if (host) value = withLinks({ host, tls, url: siteUrl(host, tls, c), enforced: finished, source: "app" });
    // Development without APP_URL: the dev server's own address.
    else if (c.NODE_ENV !== "production") {
      value = withLinks({ host, tls, url: "http://localhost:3000", enforced: true, source: "none" });
    } else value = withLinks({ host, tls, enforced: false, source: "none" });
  }
  cached = { value, at: Date.now(), appUrl: c.APP_URL };
  return value;
}

export function invalidateSiteSettings(): void {
  cached = undefined;
}

/** Every address IT Hub answers on: its own and, with the tunnel on, the internet address. */
export function siteUrls(s: SiteSettings): string[] {
  return [...new Set([s.url, s.internetUrl].filter((u): u is string => !!u))];
}

/**
 * The addresses sign-in and the origin check insist on, or undefined while there's none or the
 * setup wizard isn't finished (then any address works). The first is the site's own address.
 */
export async function appUrls(): Promise<string[] | undefined> {
  const s = await loadSiteSettings();
  if (!s.enforced) return undefined;
  const urls = siteUrls(s);
  return urls.length ? urls : undefined;
}

/** The site's own address once enforced (see appUrls). */
export async function appUrl(): Promise<string | undefined> {
  return (await appUrls())?.[0];
}

/** The address set in Admin → Address and HTTPS, enforced or not: for showing it (redirect URI…). */
export async function plannedUrl(): Promise<string | undefined> {
  return (await loadSiteSettings()).url;
}

/** The address for links in emails, notifications and exports (no request to go by). */
export async function linkUrl(): Promise<string | undefined> {
  return (await loadSiteSettings()).linkUrl;
}

/** The host a request came in on, as the browser sees it (Caddy sets X-Forwarded-Host). */
export function requestHost(headers: Headers): string | undefined {
  return (headers.get("x-forwarded-host") ?? headers.get("host"))?.toLowerCase() || undefined;
}

/** The origin a request came in on, as the browser sees it (Caddy sets X-Forwarded-Proto). */
export function requestOrigin(headers: Headers): string | undefined {
  const host = requestHost(headers);
  if (!host) return undefined;
  const proto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "http";
  return `${proto}://${host}`;
}

/**
 * Where to send someone to sign in with Microsoft when it isn't here: the internet address, once
 * remote access works and the request came in on another address (decision 44). Undefined when
 * Microsoft sign-in can start here.
 */
export function microsoftSignInElsewhere(s: SiteSettings, headers: Headers): string | undefined {
  if (!s.internetUrl || s.microsoftUrl !== s.internetUrl) return undefined;
  return requestOrigin(headers) === s.internetUrl ? undefined : s.internetUrl;
}

/** Which of these addresses the request came in on, if any. */
export function urlForHost(urls: readonly string[], headers: Headers): string | undefined {
  const host = requestHost(headers);
  return host ? urls.find((u) => new URL(u).host.toLowerCase() === host) : undefined;
}

/**
 * The address to put in links. For a request: the site's address it came in on (its own or the
 * internet one), else the site's own address, else the request's. Without one: the link address.
 */
export async function baseUrlFor(headers?: Headers): Promise<string> {
  const s = await loadSiteSettings();
  if (!headers) return s.linkUrl ?? "";
  return urlForHost(siteUrls(s), headers) ?? s.url ?? requestOrigin(headers) ?? "";
}
