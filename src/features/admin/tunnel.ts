import "server-only";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Actor } from "@/server/actor";
import { formatDateTime } from "@/lib/format";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { loadEntraSettings } from "@/server/entra";
import { BadRequestError } from "@/server/errors";
import { logger } from "@/server/logger";
import { afterCommit, mutate, unchanged } from "@/server/mutate";
import { clearSettingsCache, getSetting, getSettingFresh, writeSetting } from "@/server/settings";
import { invalidateSiteSettings, loadSiteSettings, requestHost } from "@/server/site";
import { resolveSecret, setStoredSecret, type SecretSource } from "@/server/stored-secrets";
import { TUNNEL_SERVICE_URL } from "./caddyfile";
import { ACCESS_HEADER, certsUrl, KEYS_UNREACHABLE, verifyAccessToken } from "./cloudflare-access";
import { SaveTunnelInput } from "./schemas";
import { writeAtomically, writeCaddyConfig } from "./site-setup";

/**
 * Remote access through a Cloudflare Tunnel, behind Cloudflare Access (decision 44).
 *
 * The admin creates the tunnel, its public hostname and the Access application in the Cloudflare
 * dashboard (this page shows what to enter) and pastes the tunnel token here. IT Hub writes the
 * token where the connector container (docker/tunnel) reads it; the connector runs cloudflared,
 * which reaches only Caddy's tunnel listener, and Caddy asks IT Hub (TUNNEL_CHECK_PATH) to check
 * each request's Cloudflare Access token. IT Hub never holds a Cloudflare API key.
 */

// ── The token

export interface TunnelToken {
  token: string;
  accountTag: string;
  tunnelId: string;
}

/**
 * Finds the tunnel token in what was pasted: the token itself, or the whole command the Cloudflare
 * dashboard shows (cloudflared service install eyJ…, docker run … --token eyJ…).
 */
export function parseTunnelToken(raw: string): TunnelToken | undefined {
  const candidates = raw.match(/eyJ[A-Za-z0-9+/_-]{20,}={0,2}/g) ?? [];
  for (const token of candidates.sort((a, b) => b.length - a.length)) {
    try {
      const json = JSON.parse(Buffer.from(token.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as {
        a?: unknown;
        t?: unknown;
        s?: unknown;
      };
      if (
        typeof json.a === "string" &&
        /^[a-f0-9]{32}$/i.test(json.a) &&
        typeof json.t === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(json.t) &&
        typeof json.s === "string" &&
        json.s.length >= 16
      ) {
        return { token, accountTag: json.a.toLowerCase(), tunnelId: json.t.toLowerCase() };
      }
    } catch {
      // not this one
    }
  }
  return undefined;
}

// ── The connector's status (docker/tunnel/supervisor.mjs writes it)

export type ConnectorState = "off" | "starting" | "connected" | "connecting" | "failed" | "not-running";

export interface ConnectorStatus {
  state: ConnectorState;
  /** Connections to Cloudflare's edge (cloudflared keeps up to 4). */
  connections: number;
  message?: string;
  /** When the state last changed. */
  since?: string;
  version?: string;
  tunnelId?: string;
}

const STATUS_MAX_AGE_MS = 30_000; // the connector writes its status every 5 seconds

export async function readConnectorStatus(): Promise<ConnectorStatus | undefined> {
  const dir = config().TUNNEL_DIR;
  if (!dir) return undefined;
  const raw = await readFile(join(dir, "status.json"), "utf8").catch(() => "");
  let s: Partial<ConnectorStatus> & { at?: string } = {};
  try {
    s = JSON.parse(raw) as typeof s;
  } catch {
    // missing or half-written: treated as not running
  }
  if (!s.at || Date.now() - Date.parse(s.at) > STATUS_MAX_AGE_MS) {
    return {
      state: "not-running",
      connections: 0,
      message: "The connector container isn't running. On the server: docker compose up -d tunnel",
    };
  }
  return {
    state: s.state ?? "not-running",
    connections: s.connections ?? 0,
    message: s.message,
    since: s.since,
    version: s.version,
    tunnelId: s.tunnelId,
  };
}

// ── What Admin → Remote access shows

export interface TunnelVisit {
  at: string;
  email?: string;
}
export interface TunnelRefusal {
  at: string;
  reason: string;
  path?: string;
}

export interface TunnelView {
  enabled: boolean;
  host: string;
  accessTeam: string;
  accessAud: string;
  linksUseInternet: boolean;
  hasToken: boolean;
  tokenSource: SecretSource;
  tunnelId?: string;
  /** IT Hub runs the connector here (the Docker install); false in development and tests. */
  managed: boolean;
  /** What to enter as the public hostname's service in Cloudflare. */
  serviceUrl: string;
  siteHost: string;
  internetUrl?: string;
  /** Microsoft sign-in is set up, and the internet address needs its own redirect URI. */
  entraRedirectUri?: string;
  connector?: ConnectorStatus;
  lastVisit?: TunnelVisit;
  lastRefusal?: TunnelRefusal;
}

const SEEN_KEY = "tunnel.lastSeen";
const REFUSED_KEY = "tunnel.lastRefused";

export async function getTunnelSetup(): Promise<TunnelView> {
  invalidateSiteSettings();
  const [enabled, host, accessTeam, accessAud, linksUseInternet, token, site, entra, connector, seen, refused] =
    await Promise.all([
      getSettingFresh("tunnel.enabled"),
      getSettingFresh("tunnel.host"),
      getSettingFresh("tunnel.accessTeam"),
      getSettingFresh("tunnel.accessAud"),
      getSettingFresh("tunnel.linksUseInternet"),
      resolveSecret("cloudflare_tunnel_token"),
      loadSiteSettings(),
      loadEntraSettings(),
      readConnectorStatus(),
      db.systemState.findUnique({ where: { key: SEEN_KEY } }),
      db.systemState.findUnique({ where: { key: REFUSED_KEY } }),
    ]);
  const internetUrl = enabled && host ? `https://${host}` : undefined;
  return {
    enabled,
    host,
    accessTeam,
    accessAud,
    linksUseInternet,
    hasToken: !!token.value,
    tokenSource: token.source,
    tunnelId: token.value ? parseTunnelToken(token.value)?.tunnelId : undefined,
    managed: !!config().TUNNEL_DIR,
    serviceUrl: TUNNEL_SERVICE_URL,
    siteHost: site.host,
    internetUrl,
    entraRedirectUri:
      host && host !== site.host && entra.tenantId && entra.clientId
        ? `https://${host}/api/auth/callback/entra`
        : undefined,
    connector,
    lastVisit: (seen?.value as TunnelVisit | null) ?? undefined,
    lastRefusal: (refused?.value as TunnelRefusal | null) ?? undefined,
  };
}

/**
 * Saves the internet address, the Access application and (when given) the tunnel token, then
 * hands the token to the connector and updates Caddy. Turning it on needs all of them.
 */
export async function saveTunnelSettings(actor: Actor, raw: SaveTunnelInput): Promise<TunnelView> {
  const input = SaveTunnelInput.parse(raw);
  const parsed = input.token ? parseTunnelToken(input.token) : undefined;
  if (input.token && !parsed) {
    throw new BadRequestError(
      "That isn't a Cloudflare Tunnel token. Copy it from the tunnel's install command (it starts with eyJ).",
    );
  }
  const stored = await resolveSecret("cloudflare_tunnel_token");
  if (input.enabled) {
    const missing = [
      !input.host && "the public hostname",
      !input.accessTeam && "the team domain",
      !input.accessAud && "the Application Audience (AUD) tag",
      !parsed && !stored.value && "the tunnel token",
    ].filter(Boolean);
    if (missing.length) throw new BadRequestError(`To turn remote access on, enter ${missing.join(", ")}.`);
  }
  await mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "tunnel.host", input.host)) || changed;
    changed = (await writeSetting(tx, actor, "tunnel.accessTeam", input.accessTeam)) || changed;
    changed = (await writeSetting(tx, actor, "tunnel.accessAud", input.accessAud)) || changed;
    changed = (await writeSetting(tx, actor, "tunnel.linksUseInternet", input.linksUseInternet)) || changed;
    changed = (await writeSetting(tx, actor, "tunnel.enabled", input.enabled)) || changed;
    if (parsed && parsed.token !== stored.value) {
      await setStoredSecret(tx, actor, "cloudflare_tunnel_token", parsed.token);
      changed = true;
    }
    if (!changed) unchanged();
    afterCommit(() => {
      clearSettingsCache();
      invalidateSiteSettings();
    });
  });
  await applyTunnelConfig();
  return getTunnelSetup();
}

/** Turns remote access off (or back on, with what's saved). */
export async function setTunnelEnabled(actor: Actor, enabled: boolean): Promise<TunnelView> {
  const v = await getTunnelSetup();
  return saveTunnelSettings(actor, {
    host: v.host,
    accessTeam: v.accessTeam,
    accessAud: v.accessAud,
    linksUseInternet: v.linksUseInternet,
    enabled,
  });
}

/**
 * Writes the token where the connector reads it (or removes it when remote access is off). The
 * connector notices within seconds and starts, restarts or stops cloudflared. No-op where IT Hub
 * doesn't run the connector (development, tests).
 */
export async function writeTunnelConfig(): Promise<{ written: boolean }> {
  const dir = config().TUNNEL_DIR;
  if (!dir) return { written: false };
  const [enabled, host, token] = await Promise.all([
    getSettingFresh("tunnel.enabled"),
    getSettingFresh("tunnel.host"),
    resolveSecret("cloudflare_tunnel_token"),
  ]);
  const want = enabled && host && token.value ? token.value.trim() : "";
  const path = join(dir, "token");
  const current = (await readFile(path, "utf8").catch(() => "")).trim();
  if (current === want) return { written: false };
  if (want) await writeAtomically(path, `${want}\n`);
  else await rm(path, { force: true });
  logger.info({ on: !!want }, want ? "Cloudflare Tunnel token handed to the connector" : "Cloudflare Tunnel stopped");
  return { written: true };
}

async function applyTunnelConfig(): Promise<void> {
  await writeTunnelConfig();
  await writeCaddyConfig();
}

/** At startup: the connector's token matches the settings (e.g. after a restore). */
export async function ensureTunnelConfig(): Promise<void> {
  try {
    await writeTunnelConfig();
  } catch (err) {
    logger.error({ err }, "couldn't write the Cloudflare Tunnel token for the connector");
  }
}

// ── Each request through the tunnel (Caddy's forward_auth)

export type TunnelVerdict = { ok: true } | { ok: false; reason: string };

const lastWrite = new Map<string, { at: number; what: string }>();
const WRITE_EVERY_MS = 60_000;

/** True at most once a minute for the same thing, and at once when it changes. */
function due(key: string, what: string): boolean {
  const last = lastWrite.get(key);
  if (last && last.what === what && Date.now() - last.at < WRITE_EVERY_MS) return false;
  lastWrite.set(key, { at: Date.now(), what });
  return true;
}

/**
 * Remembers the last visit and the last refusal for Admin → Remote access. A log-style record of
 * what Caddy let through, not a configuration change: written directly, not through
 * mutate()/audit (every request would otherwise be audited).
 */
function remember(key: string, value: TunnelVisit | TunnelRefusal): void {
  if (!due(key, "reason" in value ? value.reason : (value.email ?? ""))) return;
  void db.systemState
    .upsert({ where: { key }, create: { key, value: { ...value } }, update: { value: { ...value } } })
    .catch((err: unknown) => logger.warn({ err }, "couldn't record a tunnel visit"));
}

export function resetTunnelMemoryForTests(): void {
  lastWrite.clear();
  accessCache = undefined;
}

/**
 * The settings each tunnel request is checked against, read together and kept 5 seconds: route
 * handlers hold their own copy of the settings cache (30 s), and turning remote access off must
 * take effect at once.
 */
let accessCache: { at: number; value: { enabled: boolean; host: string; team: string; aud: string } } | undefined;
const ACCESS_TTL_MS = 5_000;

async function loadTunnelAccess() {
  if (accessCache && Date.now() - accessCache.at < ACCESS_TTL_MS) return accessCache.value;
  const rows = await db.setting.findMany({
    where: { key: { in: ["tunnel.enabled", "tunnel.host", "tunnel.accessTeam", "tunnel.accessAud"] } },
  });
  const get = (key: string) => rows.find((r) => r.key === key)?.value;
  const str = (key: string) => (typeof get(key) === "string" ? (get(key) as string) : "");
  const value = {
    enabled: get("tunnel.enabled") === true,
    host: str("tunnel.host"),
    team: str("tunnel.accessTeam"),
    aud: str("tunnel.accessAud"),
  };
  accessCache = { at: Date.now(), value };
  return value;
}

/**
 * Whether a request that came through the Cloudflare Tunnel may go on: remote access is on, it's
 * for the internet address, and it carries a valid Cloudflare Access token for the application
 * set here. Anything else is refused, so the site is never on the internet without Access.
 */
export async function checkTunnelRequest(headers: Headers, path?: string): Promise<TunnelVerdict> {
  const { enabled, host, team, aud } = await loadTunnelAccess();
  const refuse = (reason: string): TunnelVerdict => {
    if (due(`log:${reason}`, reason)) {
      logger.warn({ event: "tunnel.refused", reason, path }, "a request through the Cloudflare Tunnel was refused");
    }
    remember(REFUSED_KEY, { at: new Date().toISOString(), reason, path });
    return { ok: false, reason };
  };
  if (!enabled) return refuse("Remote access is turned off in IT Hub (Admin → Remote access).");
  const asked = requestHost(headers);
  if (asked !== host) {
    return refuse(
      `Cloudflare sent a request for ${asked ?? "no host"}, but IT Hub's internet address is ${host}. Make them the same.`,
    );
  }
  if (!team || !aud) return refuse("Cloudflare Access isn't set up in IT Hub yet (Admin → Remote access).");
  const verdict = await verifyAccessToken(headers.get(ACCESS_HEADER), { team, aud });
  if (!verdict.ok) return refuse(verdict.reason);
  remember(SEEN_KEY, { at: new Date().toISOString(), email: verdict.email });
  return { ok: true };
}

// ── Checks (the button on Admin → Remote access, and the health page)

export interface TunnelCheck {
  name: string;
  status: "ok" | "failed" | "skipped";
  detail?: string;
}

export function describeConnector(c: ConnectorStatus | undefined): TunnelCheck {
  const name = "Connector";
  if (!c) return { name, status: "skipped", detail: "IT Hub runs the connector only in the Docker install." };
  switch (c.state) {
    case "connected":
      return { name, status: "ok", detail: `Connected to Cloudflare (${c.connections} connection(s)).` };
    case "starting":
      return { name, status: "skipped", detail: "Starting…" };
    case "off":
      return { name, status: "skipped", detail: "Not running: remote access is off." };
    default:
      return { name, status: "failed", detail: c.message ?? "Not connected to Cloudflare." };
  }
}

export async function checkTunnel(): Promise<TunnelCheck[]> {
  const v = await getTunnelSetup();
  if (!v.enabled) return [{ name: "Remote access", status: "skipped", detail: "Turned off." }];
  const checks: TunnelCheck[] = [describeConnector(v.connector)];
  // IT Hub must be able to fetch Access's signing keys, or every request is refused.
  try {
    const res = await fetch(certsUrl(v.accessTeam), { signal: AbortSignal.timeout(8_000) });
    const body = (await res.json().catch(() => ({}))) as { keys?: unknown[] };
    checks.push(
      res.ok && Array.isArray(body.keys) && body.keys.length
        ? { name: "Cloudflare Access", status: "ok", detail: `Signing keys fetched from ${v.accessTeam}.` }
        : {
            name: "Cloudflare Access",
            status: "failed",
            detail: `${v.accessTeam} answered ${res.status} without signing keys: check the team domain.`,
          },
    );
  } catch {
    checks.push({ name: "Cloudflare Access", status: "failed", detail: KEYS_UNREACHABLE });
  }
  checks.push(
    v.lastVisit
      ? {
          name: "Visits",
          status: "ok",
          detail: `Last visit through the tunnel ${formatDateTime(v.lastVisit.at)}${v.lastVisit.email ? ` (${v.lastVisit.email})` : ""}.`,
        }
      : { name: "Visits", status: "skipped", detail: `None yet: open ${v.internetUrl} from outside the office.` },
  );
  return checks;
}

/** For the health page: only while remote access is on. */
export async function tunnelHealth(): Promise<{ status: "ok" | "degraded"; detail?: string }> {
  const enabled = await getSetting("tunnel.enabled");
  if (!enabled) return { status: "ok", detail: "off" };
  const c = describeConnector(await readConnectorStatus());
  return c.status === "failed" ? { status: "degraded", detail: c.detail } : { status: "ok", detail: c.detail };
}
