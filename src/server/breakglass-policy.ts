import "server-only";
import { config, type Config } from "./config";
import { db } from "./db";
import { cidrList, clientIp, ipInList, viaCloudflare } from "./net";

export interface BreakGlassPolicy {
  /** Break-glass sign-in is offered at all. */
  enabled: boolean;
  /** Addresses it's offered to (decision 8). Empty means nobody. */
  allowed: string[];
  /** "server": BREAKGLASS_* in .env decide; "app": the account and the setting do. */
  source: "server" | "app";
}

/**
 * Decision 8, configured in the browser: on while an active break-glass account exists, from the
 * addresses in the "breakglass.allowedCidrs" setting (the first admin's address to start with).
 * BREAKGLASS_ENABLED / BREAKGLASS_ALLOWED_CIDRS in .env override either.
 */
export async function breakGlassPolicy(c: Config = config()): Promise<BreakGlassPolicy> {
  const fromEnv = c.BREAKGLASS_ALLOWED_CIDRS.length > 0;
  const [setting, active] = await Promise.all([
    fromEnv ? null : db.setting.findUnique({ where: { key: "breakglass.allowedCidrs" } }),
    c.BREAKGLASS_ENABLED === undefined ? db.user.count({ where: { kind: "BREAK_GLASS", isActive: true } }) : 0,
  ]);
  const allowed = fromEnv
    ? c.BREAKGLASS_ALLOWED_CIDRS
    : Array.isArray(setting?.value)
      ? setting.value.filter((v): v is string => typeof v === "string")
      : [];
  return {
    enabled: c.BREAKGLASS_ENABLED ?? active > 0,
    allowed,
    source: fromEnv || c.BREAKGLASS_ENABLED !== undefined ? "server" : "app",
  };
}

/**
 * Break-glass sign-in is offered to this request: from an allowed address, and never through the
 * Cloudflare Tunnel (decision 44), whatever the allowed addresses are.
 */
export async function breakGlassAllowedFor(headers: Headers): Promise<boolean> {
  if (viaCloudflare(headers)) return false;
  const p = await breakGlassPolicy();
  return p.enabled && ipInList(clientIp(headers), cidrList(p.allowed));
}
