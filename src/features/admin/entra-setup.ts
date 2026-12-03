import "server-only";
import { z } from "zod";
import { APP_ROLE_MAP } from "@/features/integrations/entra/claims";
import type { Actor } from "@/server/actor";
import { config } from "@/server/config";
import { db } from "@/server/db";
import {
  checkEntraDiscovery,
  describeFetchError,
  entraDiscoveryUrl,
  entraReady,
  invalidateEntraSettings,
  loadEntraSettings,
  type EntraSettings,
} from "@/server/entra";
import { afterCommit, mutate, unchanged } from "@/server/mutate";
import { clearSettingsCache, getSetting, getSettingFresh, writeSetting } from "@/server/settings";
import { baseUrlFor, loadSiteSettings } from "@/server/site";
import { setStoredSecret } from "@/server/stored-secrets";
import { addressAccepted } from "./entra-autosetup";
import { SaveEntraSettingsInput } from "./schemas";

export type ValueSource = EntraSettings["source"]["tenantId"];

/** What the Microsoft sign-in form shows. The secret itself never leaves the server. */
export interface EntraSetupView {
  tenantId: string;
  clientId: string;
  hasSecret: boolean;
  source: EntraSettings["source"];
  ready: boolean;
  /** Microsoft sign-in's redirect URI: at the internet address while remote access is on (decision 44). */
  redirectUri: string;
  signInUrl: string;
  /**
   * Entra only accepts HTTPS redirect URIs (or http://localhost): false means set up HTTPS or
   * remote access first.
   */
  addressOk: boolean;
  appRoles: string[];
  /** The dev/trial stand-in replaces Microsoft (OIDC_DISCOVERY_URL); Graph checks are skipped. */
  standIn: boolean;
  /** When the client secret IT Hub created expires (automatic setup), ISO; "" when unknown. */
  secretExpiresAt: string;
  /**
   * With remote access on, the office address's redirect URI too, when Microsoft accepts it: sign-in
   * uses it until the first visit through the tunnel, and the mailbox sign-in from the office.
   */
  officeRedirectUri?: string;
  /** Active Directory sign-in is on: roles come from AD groups, so Entra role assignments aren't needed. */
  adEnabled: boolean;
}

/** `requestHeaders`: for the addresses to show before the site's own address is set. */
export async function getEntraSetup(requestHeaders?: Headers): Promise<EntraSetupView> {
  invalidateEntraSettings();
  const [s, base, secretExpiresAt, adEnabled, site] = await Promise.all([
    loadEntraSettings(),
    baseUrlFor(requestHeaders),
    getSettingFresh("entra.secretExpiresAt"),
    getSetting("ad.enabled"),
    loadSiteSettings(),
  ]);
  const c = config();
  const callback = (u: string) => new URL("/api/auth/callback/entra", u).href;
  // With remote access on, Microsoft sign-in moves to the internet address (decision 44).
  const signInBase = site.internetUrl ?? base;
  // Where people sign in now: the internet address once a visit came through it.
  const signInAt = site.internetUrl && site.microsoftUrl === site.internetUrl ? site.internetUrl : base;
  const officeBase = site.url ?? base;
  const office = officeBase && site.internetUrl && addressAccepted(officeBase) ? callback(officeBase) : undefined;
  return {
    tenantId: s.tenantId ?? "",
    clientId: s.clientId ?? "",
    hasSecret: !!s.clientSecret,
    source: s.source,
    ready: entraReady(s),
    redirectUri: signInBase ? callback(signInBase) : "",
    officeRedirectUri: office && office !== callback(site.internetUrl!) ? office : undefined,
    signInUrl: signInAt ? new URL("/sign-in", signInAt).href : "/sign-in",
    addressOk: !!signInBase && addressAccepted(signInBase),
    appRoles: Object.keys(APP_ROLE_MAP),
    standIn: !!c.OIDC_DISCOVERY_URL,
    secretExpiresAt: s.source.clientSecret === "app" ? secretExpiresAt : "",
    adEnabled,
  };
}

/**
 * Saves what the admin entered. Values the installer set (.env, secret file) win and can't be
 * changed here, so those fields are ignored. One transaction; audited without the secret.
 */
export async function saveEntraSettings(actor: Actor, raw: SaveEntraSettingsInput): Promise<EntraSetupView> {
  const input = SaveEntraSettingsInput.parse(raw);
  invalidateEntraSettings();
  const current = await loadEntraSettings();
  await mutate(actor, async (tx) => {
    let changed = false;
    if (current.source.tenantId !== "server")
      changed = (await writeSetting(tx, actor, "entra.tenantId", input.tenantId)) || changed;
    if (current.source.clientId !== "server")
      changed = (await writeSetting(tx, actor, "entra.clientId", input.clientId)) || changed;
    if (current.source.clientSecret !== "server") {
      if (input.clientSecret) {
        await setStoredSecret(tx, actor, "entra_client_secret", input.clientSecret);
        // A secret pasted by hand: the automatic setup's expiry date and key no longer apply.
        await writeSetting(tx, actor, "entra.secretExpiresAt", "");
        await writeSetting(tx, actor, "entra.secretKeyId", "");
        changed = true;
      } else if (input.clearSecret && current.source.clientSecret === "app") {
        await setStoredSecret(tx, actor, "entra_client_secret", "");
        changed = true;
      }
    }
    if (!changed) unchanged();
    afterCommit(() => {
      clearSettingsCache();
      invalidateEntraSettings();
    });
  });
  return getEntraSetup();
}

export interface CheckItem {
  name: string;
  status: "ok" | "failed" | "skipped";
  detail?: string;
}

/** Microsoft's AADSTS codes for the mistakes people actually make, in plain words. */
const AADSTS_HINTS: Record<string, string> = {
  AADSTS7000215: "The client secret is wrong. Copy the secret's Value, not its Secret ID.",
  AADSTS7000222: "The client secret has expired. Create a new one under Certificates & secrets.",
  AADSTS700016: "There's no app with this client ID in the tenant. Check the Application (client) ID.",
  AADSTS90002: "The tenant wasn't found. Check the Directory (tenant) ID.",
  AADSTS900023: "That isn't a valid tenant. Check the Directory (tenant) ID.",
  AADSTS50034: "Check the Directory (tenant) ID.",
};

function explainTokenError(body: unknown, status: number): string {
  const parsed = z
    .object({ error_description: z.string().optional(), error_codes: z.array(z.number()).optional() })
    .safeParse(body);
  const description = parsed.success ? (parsed.data.error_description ?? "") : "";
  const code = /AADSTS\d+/.exec(description)?.[0];
  if (code && AADSTS_HINTS[code]) return `${AADSTS_HINTS[code]} (${code})`;
  return description ? description.split("\n")[0]!.slice(0, 240) : `Microsoft answered HTTP ${status}.`;
}

/**
 * Checks each piece Microsoft sign-in and the directory sync need, in order, stopping at the
 * first failure: the sign-in metadata, the client ID + secret, then Graph's admin consent.
 */
export async function checkEntraSetup(fetchImpl: typeof fetch = fetch): Promise<CheckItem[]> {
  invalidateEntraSettings();
  const s = await loadEntraSettings();
  const c = config();
  if (!entraReady(s)) {
    return [
      {
        name: "Microsoft sign-in details",
        status: "failed",
        detail: "Enter the tenant ID, client ID and client secret first.",
      },
    ];
  }
  const items: CheckItem[] = [];
  const discovery = await checkEntraDiscovery(s, fetchImpl, c);
  items.push({
    name: "Reach Microsoft (sign-in metadata)",
    status: discovery.status === "ok" ? "ok" : "failed",
    detail: discovery.detail,
  });
  if (discovery.status !== "ok") return items;

  const graphOff = "Skipped: this server uses the test stand-in instead of Microsoft.";
  if (c.ENTRA_GRAPH_DISABLED || c.OIDC_DISCOVERY_URL) {
    items.push({ name: "Client ID and secret", status: "skipped", detail: graphOff });
    items.push({ name: "Directory sync permissions (Graph)", status: "skipped", detail: graphOff });
    return items;
  }

  // Client credentials prove the client ID + secret pair (sign-in itself only fails later, at the callback).
  let token: string;
  try {
    const meta = (await (
      await fetchImpl(entraDiscoveryUrl(s.tenantId, c), { signal: AbortSignal.timeout(4_000) })
    ).json()) as { token_endpoint: string };
    const res = await fetchImpl(meta.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: s.clientId,
        client_secret: s.clientSecret,
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      items.push({ name: "Client ID and secret", status: "failed", detail: explainTokenError(body, res.status) });
      return items;
    }
    token = z.object({ access_token: z.string() }).parse(body).access_token;
    items.push({ name: "Client ID and secret", status: "ok" });
  } catch (err) {
    items.push({ name: "Client ID and secret", status: "failed", detail: describeFetchError(err) });
    return items;
  }

  // Application permissions with admin consent: one read each, like the nightly sync does.
  const missing: string[] = [];
  for (const [permission, path] of [
    ["User.Read.All", "/users?$top=1&$select=id"],
    ["GroupMember.Read.All", "/groups?$top=1&$select=id"],
  ] as const) {
    try {
      const res = await fetchImpl(`https://graph.microsoft.com/v1.0${path}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401 || res.status === 403) missing.push(permission);
      else if (!res.ok) {
        items.push({
          name: "Directory sync permissions (Graph)",
          status: "failed",
          detail: `graph.microsoft.com answered HTTP ${res.status}.`,
        });
        return items;
      }
    } catch (err) {
      items.push({
        name: "Directory sync permissions (Graph)",
        status: "failed",
        detail: `graph.microsoft.com: ${describeFetchError(err)}`,
      });
      return items;
    }
  }
  items.push(
    missing.length === 0
      ? { name: "Directory sync permissions (Graph)", status: "ok" }
      : {
          name: "Directory sync permissions (Graph)",
          status: "failed",
          detail: `Missing admin consent for ${missing.join(" and ")} (Application). In the app registration: API permissions → add them → Grant admin consent.`,
        },
  );
  return items;
}

/** The most recent Microsoft sign-in since `since`, so the wizard can confirm a test sign-in worked. */
export async function latestMicrosoftSignIn(since: Date) {
  return db.user.findFirst({
    where: { kind: "ENTRA", lastLoginAt: { gte: since } },
    orderBy: { lastLoginAt: "desc" },
    select: { name: true, email: true, roles: true, lastLoginAt: true },
  });
}
