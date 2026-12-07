import "server-only";
import { createHash } from "node:crypto";
import type { Actor } from "@/server/actor";
import { assertCan } from "@/server/authz";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { entraReady, loadEntraSettings } from "@/server/entra";
import { BadRequestError, ConflictError } from "@/server/errors";
import { afterCommit, mutate, unchanged } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { loadSiteSettings } from "@/server/site";
import { setStoredSecret } from "@/server/stored-secrets";
import { TEAMS_MESSAGES_PATH, resetTeamsRuntime } from "./app";
import { ChannelRef, listChannels } from "./conversations";
import { LAST_ACTIVITY_KEY } from "./handlers";
import { applicationIdUri, teamsManifest, teamsPackage } from "./manifest";
import { SaveTeamsBotInput, SaveTeamsChannelsInput, SetTeamsEnabledInput } from "./schemas";
import { LAST_SEND_ERROR_KEY, LAST_SEND_KEY } from "./send";
import { LAST_TAB_ERROR_KEY, LAST_TAB_SIGN_IN_KEY } from "./tab-sign-in";
import { loadTeamsSettings } from "./settings";
import { BotTokenError, requestBotToken } from "./token";

/**
 * Admin → Teams (PLAN.md §13.2): what's needed first, the bot's credentials ("Save and check"),
 * the messaging endpoint and Cloudflare bypasses, the app package, the channels, and status.
 */

/** Paths that skip Cloudflare Access (proposal B): the bot, the tab, and the compiled assets. */
export const ACCESS_BYPASS_PATHS = [TEAMS_MESSAGES_PATH, "/teams/", "/_next/static/"] as const;

/** The app package's version, raised when the manifest changes (log-style state, not audited). */
const PACKAGE_KEY = "teams.package";

async function readState<T>(key: string): Promise<T | undefined> {
  const row = await db.systemState.findUnique({ where: { key } });
  return (row?.value as T | null) ?? undefined;
}

export interface TeamsAdminView {
  enabled: boolean;
  botAppId: string;
  hasSecret: boolean;
  secretFromServer: boolean;
  /** What's needed first (§13.2 step 1). */
  prerequisites: { remoteAccess: boolean; remoteAccessWorks: boolean; microsoftSignIn: boolean };
  internetUrl?: string;
  messagingEndpoint?: string;
  bypassPaths: readonly string[];
  /** Teams single sign-on for the tab: the sign-in app's Application ID URI (proposal C). */
  signOn?: {
    clientId: string;
    applicationIdUri: string;
  };
  /** The tab's last sign-in, and the last one refused (with why, if since), for checking the setup. */
  tabSignIn: { lastSignInAt?: string; lastError?: { at: string; error: string } };
  /** Why the package can't be built yet, or undefined when it can. */
  packageBlocked?: string;
  channels: Array<{ key: string; team: string; channel: string }>;
  itChannel: string;
  announcementsChannel: string;
  status: {
    people: number;
    teams: number;
    lastActivityAt?: string;
    lastSendAt?: string;
    lastSendError?: { at: string; error: string };
  };
  /** The Admin has a chat with the bot, so "Send me a test message" can work. */
  canTest: boolean;
}

export async function getTeamsAdminView(actor: Actor): Promise<TeamsAdminView> {
  assertCan(actor, "teams.configure");
  const [s, site, entra, channels, personal, lastActivity, lastSend, lastSendError, mine, lastTab, lastTabError] =
    await Promise.all([
      loadTeamsSettings(),
      loadSiteSettings(),
      loadEntraSettings(),
      listChannels(),
      db.teamsConversationRef.count({ where: { userId: { not: null } } }),
      readState<{ at: string }>(LAST_ACTIVITY_KEY),
      readState<{ at: string }>(LAST_SEND_KEY),
      readState<{ at: string; error: string }>(LAST_SEND_ERROR_KEY),
      db.teamsConversationRef.findFirst({ where: { userId: actor.userId }, select: { id: true } }),
      readState<{ at: string }>(LAST_TAB_SIGN_IN_KEY),
      readState<{ at: string; error: string }>(LAST_TAB_ERROR_KEY),
    ]);
  const teamRows = await db.teamsConversationRef.findMany({
    where: { channelKey: { not: null } },
    select: { reference: true },
  });
  const teams = new Set(teamRows.map((r) => ChannelRef.safeParse(r.reference).data?.teamId).filter(Boolean)).size;
  const internetUrl = site.internetUrl;
  const microsoftSignIn = entraReady(entra);
  const signOn =
    internetUrl && entra.clientId
      ? {
          clientId: entra.clientId,
          applicationIdUri: applicationIdUri(internetUrl, entra.clientId),
        }
      : undefined;
  return {
    enabled: s.enabled,
    botAppId: s.botAppId,
    hasSecret: !!s.secret,
    secretFromServer: s.secretSource === "server",
    prerequisites: {
      remoteAccess: !!site.internetUrl,
      remoteAccessWorks: !!site.internetUrl && site.microsoftUrl === site.internetUrl,
      microsoftSignIn,
    },
    internetUrl,
    messagingEndpoint: internetUrl ? `${internetUrl}${TEAMS_MESSAGES_PATH}` : undefined,
    bypassPaths: ACCESS_BYPASS_PATHS,
    signOn,
    tabSignIn: {
      lastSignInAt: lastTab?.at,
      lastError: lastTabError && (!lastTab || lastTabError.at > lastTab.at) ? lastTabError : undefined,
    },
    packageBlocked: !internetUrl
      ? "Turn remote access on first (Admin → Remote access): Teams reaches IT Hub at the internet address."
      : !entra.clientId
        ? "Set up Microsoft sign-in first: the tab signs people in with it."
        : !s.botAppId
          ? "Save the bot's app ID first."
          : undefined,
    channels,
    itChannel: s.itChannel,
    announcementsChannel: s.announcementsChannel,
    status: {
      people: personal,
      teams,
      lastActivityAt: lastActivity?.at,
      lastSendAt: lastSend?.at,
      lastSendError: lastSendError && (!lastSend || lastSendError.at > lastSend.at) ? lastSendError : undefined,
    },
    canTest: !!mine && s.enabled,
  };
}

/**
 * "Save and check": the bot signs in to Entra with the app ID and secret (a Bot Framework token).
 * Saved, and Teams turned on, only when that works; otherwise the page says what Microsoft said.
 */
export async function saveTeamsBot(
  actor: Actor,
  raw: SaveTeamsBotInput,
  opts: { fetchFn?: typeof fetch } = {},
): Promise<{ message: string }> {
  assertCan(actor, "teams.configure");
  const input = SaveTeamsBotInput.parse(raw);
  const s = await loadTeamsSettings();
  if (!s.tenantId) throw new BadRequestError("Set up Microsoft sign-in first: the bot is registered in its tenant.");
  const secret = input.secret || s.secret;
  if (!secret) throw new BadRequestError("Enter the bot's client secret.");
  if (!input.secret && s.secretSource === "app" && s.botAppId && s.botAppId !== input.botAppId) {
    throw new BadRequestError("The app ID changed: enter its client secret too.");
  }
  try {
    await requestBotToken(
      { tenantId: s.tenantId, appId: input.botAppId, secret, loginEndpoint: s.cloud.loginEndpoint },
      s.cloud.botScope,
      opts.fetchFn,
    );
  } catch (err) {
    if (err instanceof BotTokenError) throw new BadRequestError(err.message);
    throw err;
  }
  await mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "teams.botAppId", input.botAppId)) || changed;
    if (input.secret && input.secret !== s.secret) {
      await setStoredSecret(tx, actor, "teams_bot_client_secret", input.secret);
      changed = true;
    }
    changed = (await writeSetting(tx, actor, "teams.enabled", true)) || changed;
    if (!changed) unchanged();
    afterCommit(() => {
      clearSettingsCache();
      resetTeamsRuntime();
    });
  });
  return { message: "The bot signed in to Microsoft. Teams is on." };
}

/** Turns Teams off (nothing is sent; the endpoint answers 503) or back on. */
export async function setTeamsEnabled(actor: Actor, raw: { enabled: boolean }): Promise<void> {
  assertCan(actor, "teams.configure");
  const { enabled } = SetTeamsEnabledInput.parse(raw);
  const s = await loadTeamsSettings();
  if (enabled && !(s.botAppId && s.secret)) throw new BadRequestError("Save the bot's app ID and secret first.");
  await mutate(actor, async (tx) => {
    if (!(await writeSetting(tx, actor, "teams.enabled", enabled))) unchanged();
    afterCommit(() => {
      clearSettingsCache();
      resetTeamsRuntime();
    });
  });
}

/** The IT channel (P1/P2 posts) and the announcements channel (major incidents), proposal F. */
export async function saveTeamsChannels(actor: Actor, raw: SaveTeamsChannelsInput): Promise<void> {
  assertCan(actor, "teams.configure");
  const input = SaveTeamsChannelsInput.parse(raw);
  const known = new Set((await listChannels()).map((c) => c.key));
  for (const key of [input.itChannel, input.announcementsChannel])
    if (key && !known.has(key)) throw new BadRequestError("That channel isn't one the app is in any more. Pick again.");
  await mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "teams.itChannel", input.itChannel)) || changed;
    changed = (await writeSetting(tx, actor, "teams.announcementsChannel", input.announcementsChannel)) || changed;
    if (!changed) unchanged();
    afterCommit(() => clearSettingsCache());
  });
}

/** "Send me a test message": a message in the Admin's own chat with the bot, from the worker. */
export async function queueTeamsTestMessage(actor: Actor): Promise<void> {
  assertCan(actor, "teams.configure");
  const s = await loadTeamsSettings();
  if (!s.enabled) throw new BadRequestError("Teams is off.");
  const mine = await db.teamsConversationRef.findFirst({ where: { userId: actor.userId }, select: { id: true } });
  if (!mine)
    throw new ConflictError("The bot can't message you yet: open IT Hub's app in Teams (or say hi to the bot) first.");
  await enqueue("teams", "test", { userId: actor.userId }, { attempts: 3 });
}

/**
 * The app package (manifest and icons) for the Teams admin center. Its version goes up whenever
 * the manifest changes, so Teams accepts the new upload as an update.
 */
export async function buildTeamsPackage(actor: Actor): Promise<{ filename: string; body: Uint8Array }> {
  const view = await getTeamsAdminView(actor);
  if (view.packageBlocked) throw new BadRequestError(view.packageBlocked);
  const s = await loadTeamsSettings();
  const input = {
    botAppId: s.botAppId,
    signInClientId: s.signInClientId!,
    internetUrl: view.internetUrl!,
    appName: config().APP_NAME,
  };
  const hash = createHash("sha256")
    .update(JSON.stringify(teamsManifest({ ...input, version: "0" })))
    .digest("hex");
  const prev = await readState<{ hash: string; patch: number }>(PACKAGE_KEY);
  const patch = prev?.hash === hash ? prev.patch : (prev?.patch ?? 0) + 1;
  if (prev?.hash !== hash) {
    // A log-style record (which version was handed out), not a configuration change.
    const value = { hash, patch };
    await db.systemState.upsert({
      where: { key: PACKAGE_KEY },
      create: { key: PACKAGE_KEY, value },
      update: { value },
    });
  }
  const slug =
    config()
      .APP_NAME.toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "it-hub";
  return { filename: `${slug}-teams-1.0.${patch}.zip`, body: teamsPackage({ ...input, version: `1.0.${patch}` }) };
}

/** The `teams` health check: degraded (never down) when the last send failed. */
export async function teamsHealth(): Promise<{ status: "ok" | "degraded"; detail?: string }> {
  const s = await loadTeamsSettings();
  if (!s.enabled) return { status: "ok", detail: "off" };
  const [lastSend, lastError, people] = await Promise.all([
    readState<{ at: string }>(LAST_SEND_KEY),
    readState<{ at: string; error: string }>(LAST_SEND_ERROR_KEY),
    db.teamsConversationRef.count({ where: { userId: { not: null } } }),
  ]);
  if (lastError && (!lastSend || lastError.at > lastSend.at)) return { status: "degraded", detail: lastError.error };
  return { status: "ok", detail: `${people} ${people === 1 ? "person" : "people"} reachable` };
}
