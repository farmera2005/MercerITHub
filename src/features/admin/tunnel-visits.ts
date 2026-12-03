import "server-only";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { viaCloudflare } from "@/server/net";
import { invalidateSiteSettings, requestHost, TUNNEL_VISIT_KEY } from "@/server/site";

export { TUNNEL_VISIT_KEY };

/**
 * The last visit through the Cloudflare Tunnel (decision 44), for Admin → Remote access: when, and
 * whether Cloudflare Access had signed the visitor in. Access adds its token to every request it
 * lets through, so a visit without one means no Access application covers the internet address,
 * and anyone on the internet reaches IT Hub's sign-in page. A visit at the internet address also
 * shows remote access works, so Microsoft sign-in moves there (SiteSettings.microsoftUrl).
 */
export interface TunnelVisit {
  at: string;
  /** Came with a Cloudflare Access sign-in. */
  access: boolean;
  /** Who Access signed in, as Cloudflare reports it. */
  email?: string;
  /** The address it came in on (Caddy's tunnel listener serves only the internet address). */
  host?: string;
}

const WRITE_EVERY_MS = 60_000;
let last: { at: number; access: boolean; host?: string } | undefined;

/**
 * Notes a page request that came through the tunnel (the root layout calls it). A log-style record,
 * not a configuration change: written directly, not through mutate()/audit (every page view would
 * otherwise be audited), at most once a minute, and at once when Access or the address changes.
 */
export async function noteTunnelVisit(headers: Headers): Promise<void> {
  if (!viaCloudflare(headers)) return;
  const access = headers.has("cf-access-jwt-assertion");
  const host = requestHost(headers)?.slice(0, 253);
  if (last && last.access === access && last.host === host && Date.now() - last.at < WRITE_EVERY_MS) return;
  last = { at: Date.now(), access, host };
  const email = headers.get("cf-access-authenticated-user-email")?.slice(0, 254) || undefined;
  const value: TunnelVisit = {
    at: new Date().toISOString(),
    access,
    ...(access && email ? { email } : {}),
    ...(host ? { host } : {}),
  };
  await db.systemState
    .upsert({
      where: { key: TUNNEL_VISIT_KEY },
      create: { key: TUNNEL_VISIT_KEY, value: { ...value } },
      update: { value: { ...value } },
    })
    .then(() => invalidateSiteSettings())
    .catch((err: unknown) => logger.warn({ err }, "couldn't record a tunnel visit"));
}

export function resetTunnelVisitsForTests(): void {
  last = undefined;
}
