import "server-only";
import type { CloudEnvironment } from "@microsoft/teams.api";
import { config } from "@/server/config";
import { loadEntraSettings } from "@/server/entra";
import { getSettingFresh } from "@/server/settings";
import { resolveSecret, type SecretSource } from "@/server/stored-secrets";
import { defaultServiceUrl, teamsCloud } from "./cloud";
import type { BotCredentials } from "./token";

/** What IT Hub needs to talk to Teams (PLAN.md §13.2 "Admin → Teams"). */
export interface TeamsSettings {
  enabled: boolean;
  botAppId: string;
  secret?: string;
  secretSource: SecretSource;
  /** Microsoft sign-in's tenant: the bot is registered single-tenant there (proposal A). */
  tenantId?: string;
  /** Microsoft sign-in's app, which Teams single sign-on for the tab uses (proposal C). */
  signInClientId?: string;
  itChannel: string;
  announcementsChannel: string;
  cloud: CloudEnvironment;
  /** The stand-in in development and tests; Microsoft's otherwise. */
  defaultServiceUrl: string;
}

export async function loadTeamsSettings(): Promise<TeamsSettings> {
  const [enabled, botAppId, secret, itChannel, announcementsChannel, entra] = await Promise.all([
    getSettingFresh("teams.enabled"),
    getSettingFresh("teams.botAppId"),
    resolveSecret("teams_bot_client_secret"),
    getSettingFresh("teams.itChannel"),
    getSettingFresh("teams.announcementsChannel"),
    loadEntraSettings(),
  ]);
  const standin = config().TEAMS_CLOUD_URL;
  return {
    enabled,
    botAppId,
    secret: secret.value,
    secretSource: secret.source,
    tenantId: entra.tenantId,
    signInClientId: entra.clientId,
    itChannel,
    announcementsChannel,
    cloud: teamsCloud(standin),
    defaultServiceUrl: defaultServiceUrl(standin),
  };
}

/** The bot can sign in: its app ID and secret, and the tenant. */
export function botCredentials(s: TeamsSettings): BotCredentials | undefined {
  if (!s.botAppId || !s.secret || !s.tenantId) return undefined;
  return { tenantId: s.tenantId, appId: s.botAppId, secret: s.secret, loginEndpoint: s.cloud.loginEndpoint };
}

/** Teams is on and can work: switched on, with the bot's credentials. */
export function teamsLive(s: TeamsSettings): boolean {
  return s.enabled && !!botCredentials(s);
}
