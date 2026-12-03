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
import { invalidateSiteSettings, loadSiteSettings } from "@/server/site";
import { resolveSecret, setStoredSecret, type SecretSource } from "@/server/stored-secrets";
import { TUNNEL_SERVICE_URL } from "./caddyfile";
import { SaveTunnelInput } from "./schemas";
import { writeAtomically, writeCaddyConfig } from "./site-setup";
import { TUNNEL_VISIT_KEY, type TunnelVisit } from "./tunnel-visits";

/**
 * Remote access through a Cloudflare Tunnel (decision 44).
 *
 * The admin creates the tunnel and its published route (and, recommended, a Cloudflare Access
 * application) in the Cloudflare dashboard, which this page walks through, and pastes the tunnel
 * token and the internet address here. IT Hub writes the token where the connector container
 * (docker/tunnel) reads it; the connector runs cloudflared, which reaches only Caddy's tunnel
 * listener, and that listener serves only the internet address. IT Hub never holds a Cloudflare
 * API key, and needs nothing from the Access application.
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

export interface TunnelView {
  enabled: boolean;
  host: string;
  linksUseInternet: boolean;
  hasToken: boolean;
  tokenSource: SecretSource;
  tunnelId?: string;
  /** IT Hub runs the connector here (the Docker install); false in development and tests. */
  managed: boolean;
  /** What to enter as the published route's Service URL in Cloudflare. */
  serviceUrl: string;
  siteHost: string;
  internetUrl?: string;
  /**
   * Microsoft sign-in is set up: the redirect URI it needs at the internet address, where it moves
   * (unless that's the office address's own).
   */
  entraRedirectUri?: string;
  /** Microsoft sign-in happens at the internet address now: a visit has come through it. */
  microsoftAtInternet: boolean;
  connector?: ConnectorStatus;
  lastVisit?: TunnelVisit;
}

const entraCallback = (base?: string) => (base ? new URL("/api/auth/callback/entra", base).href : undefined);

export async function getTunnelSetup(): Promise<TunnelView> {
  invalidateSiteSettings();
  const [enabled, host, linksUseInternet, token, site, entra, connector, seen] = await Promise.all([
    getSettingFresh("tunnel.enabled"),
    getSettingFresh("tunnel.host"),
    getSettingFresh("tunnel.linksUseInternet"),
    resolveSecret("cloudflare_tunnel_token"),
    loadSiteSettings(),
    loadEntraSettings(),
    readConnectorStatus(),
    db.systemState.findUnique({ where: { key: TUNNEL_VISIT_KEY } }),
  ]);
  const internetUrl = enabled && host ? `https://${host}` : undefined;
  return {
    enabled,
    host,
    linksUseInternet,
    hasToken: !!token.value,
    tokenSource: token.source,
    tunnelId: token.value ? parseTunnelToken(token.value)?.tunnelId : undefined,
    managed: !!config().TUNNEL_DIR,
    serviceUrl: TUNNEL_SERVICE_URL,
    siteHost: site.host,
    internetUrl,
    entraRedirectUri:
      host && entra.tenantId && entra.clientId && entraCallback(`https://${host}`) !== entraCallback(site.url)
        ? entraCallback(`https://${host}`)
        : undefined,
    microsoftAtInternet: !!internetUrl && site.microsoftUrl === internetUrl,
    connector,
    lastVisit: (seen?.value as TunnelVisit | null) ?? undefined,
  };
}

/**
 * Saves the internet address and (when given) the tunnel token, then hands the token to the
 * connector and updates Caddy. Turning it on needs both.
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
    const missing = [!parsed && !stored.value && "the tunnel token", !input.host && "the internet address"].filter(
      Boolean,
    );
    if (missing.length) throw new BadRequestError(`To turn remote access on, enter ${missing.join(" and ")}.`);
  }
  await mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "tunnel.host", input.host)) || changed;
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

// ── Checks (the button on Admin → Remote access, and the health page)

export interface TunnelCheck {
  name: string;
  status: "ok" | "warning" | "failed" | "skipped";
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

/**
 * The last visit through the tunnel: none yet, signed in by Cloudflare Access, or without Access
 * (anyone on the internet reaches IT Hub's sign-in page).
 */
export function describeVisits(v: Pick<TunnelView, "lastVisit" | "internetUrl">): TunnelCheck {
  const name = "Visits";
  const visit = v.lastVisit;
  if (!visit) return { name, status: "skipped", detail: `None yet: open ${v.internetUrl} from outside the office.` };
  const when = formatDateTime(visit.at);
  return visit.access
    ? {
        name,
        status: "ok",
        detail: `Last visit ${when}, signed in with Cloudflare Access${visit.email ? ` (${visit.email})` : ""}.`,
      }
    : {
        name,
        status: "warning",
        detail: `Last visit ${when}, without a Cloudflare Access sign-in: anyone on the internet gets IT Hub's sign-in page. Add the Access application (step 3).`,
      };
}

export async function checkTunnel(): Promise<TunnelCheck[]> {
  const v = await getTunnelSetup();
  if (!v.enabled) return [{ name: "Remote access", status: "skipped", detail: "Turned off." }];
  return [describeConnector(v.connector), describeVisits(v)];
}

/** For the health page: only while remote access is on. */
export async function tunnelHealth(): Promise<{ status: "ok" | "degraded"; detail?: string }> {
  const enabled = await getSetting("tunnel.enabled");
  if (!enabled) return { status: "ok", detail: "off" };
  const c = describeConnector(await readConnectorStatus());
  return c.status === "failed" ? { status: "degraded", detail: c.detail } : { status: "ok", detail: c.detail };
}
