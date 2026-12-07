import "server-only";
import { createHash } from "node:crypto";
import { App } from "@microsoft/teams.apps";
import { logger } from "@/server/logger";
import { NextAdapter, sdkLogger } from "./adapter";
import { registerTeamsHandlers, type TeamsBot } from "./handlers";
import { botCredentials, loadTeamsSettings, type TeamsSettings } from "./settings";
import { botTokenProvider } from "./token";

/** The bot's messaging endpoint (proposal B): the only path Teams posts to. */
export const TEAMS_MESSAGES_PATH = "/api/teams/messages";

export interface TeamsRuntime {
  app: App;
  adapter: NextAdapter;
  settings: TeamsSettings;
}

let cached: { key: string; runtime: Promise<TeamsRuntime>; at: number } | undefined;
const RECHECK_MS = 5_000;

const fingerprint = (s: TeamsSettings) =>
  createHash("sha256")
    .update(JSON.stringify([s.botAppId, s.secret, s.tenantId, s.cloud, s.defaultServiceUrl]))
    .digest("hex");

/** A new SDK app for these settings: the bot's credentials, the cloud, and IT Hub's handlers. */
export function buildTeamsApp(s: TeamsSettings, bot?: TeamsBot): TeamsRuntime {
  const creds = botCredentials(s);
  if (!creds) throw new Error("Teams has no bot credentials.");
  const adapter = new NextAdapter();
  const token = botTokenProvider(creds);
  const app = new App({
    clientId: creds.appId,
    tenantId: creds.tenantId,
    token,
    httpServerAdapter: adapter,
    messagingEndpoint: TEAMS_MESSAGES_PATH,
    cloud: s.cloud,
    serviceUrl: s.defaultServiceUrl,
    logger: sdkLogger(logger),
    dangerouslyAllowUnauthenticatedRequests: false,
  });
  if (bot) registerTeamsHandlers(app, s, bot, { botToken: () => token(s.cloud.botScope) });
  return { app, adapter, settings: s };
}

/**
 * The web app's SDK instance, rebuilt when the bot's settings change; null while Teams is off.
 * Settings are read again at most every few seconds.
 */
export async function teamsRuntime(bot: TeamsBot): Promise<TeamsRuntime | null> {
  if (cached && Date.now() - cached.at < RECHECK_MS) return cached.runtime;
  const s = await loadTeamsSettings();
  if (!s.enabled || !botCredentials(s)) {
    cached = undefined;
    return null;
  }
  const key = fingerprint(s);
  if (cached?.key === key) {
    cached.at = Date.now();
    return cached.runtime;
  }
  const runtime = (async () => {
    const r = buildTeamsApp(s, bot);
    await r.app.initialize();
    return r;
  })();
  cached = { key, runtime, at: Date.now() };
  runtime.catch(() => (cached = undefined));
  return runtime;
}

/**
 * Drops this module's SDK instance, so the next request builds one from the saved settings.
 * Route handlers and server actions are separate module instances: the messaging endpoint picks up
 * a change made elsewhere within RECHECK_MS.
 */
export function resetTeamsRuntime(): void {
  cached = undefined;
}
