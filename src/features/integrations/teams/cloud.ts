import { PUBLIC, withOverrides, type CloudEnvironment } from "@microsoft/teams.api";

/**
 * Where Teams is: Microsoft's commercial cloud, or the Teams stand-in (docker/dev/teams) in
 * development and tests (PLAN.md §13.1 K). The stand-in signs Bot Framework tokens with its own
 * keys; IT Hub trusts them only through these settings, which only TEAMS_CLOUD_URL turns on.
 *
 * The stand-in's issuer must not start with its login address: the SDK treats tokens from the
 * login address as Agent 365 (Entra) tokens.
 */
export function teamsCloud(standinUrl: string | undefined): CloudEnvironment {
  if (!standinUrl) return PUBLIC;
  const base = standinUrl.replace(/\/$/, "");
  return withOverrides(PUBLIC, {
    loginEndpoint: `${base}/login`,
    tokenIssuer: `${base}/botframework`,
    openIdMetadataUrl: `${base}/botframework/v1/.well-known/openidconfiguration`,
  });
}

/** Where the bot sends to when it has no conversation to go by (Microsoft's global address). */
export function defaultServiceUrl(standinUrl: string | undefined): string {
  return standinUrl ? `${standinUrl.replace(/\/$/, "")}/teams/` : "https://smba.trafficmanager.net/teams/";
}
