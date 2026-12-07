import { strToU8, zipSync } from "fflate";
import { ACCENT, colorIcon, outlineIcon } from "./icons";

/**
 * The Teams app package (PLAN.md §13.2 "The tab" and "Admin → Teams"): manifest.json and the two
 * icons, zipped, for a Teams admin to upload in the Teams admin center. One app: the bot (personal
 * and team scopes, three commands) and the personal tab, at the internet address (decision 44).
 */

export interface ManifestInput {
  /** The bot's app (client) ID; also the Teams app's ID. */
  botAppId: string;
  /** Microsoft sign-in's app ID, which Teams single sign-on for the tab asks for a token for. */
  signInClientId: string;
  /** The internet address, e.g. https://ithub.example.com. */
  internetUrl: string;
  /** The display name (APP_NAME). */
  appName: string;
  /** "1.0.3": raised whenever the manifest changes, so Teams takes the new upload. */
  version: string;
}

export const MANIFEST_SCHEMA = "https://developer.microsoft.com/json-schemas/teams/v1.19/MicrosoftTeams.schema.json";

export const BOT_COMMANDS = [
  { title: "new", description: "Report a problem or ask IT for something" },
  { title: "status", description: "Where a ticket is up to, e.g. status INC-000123" },
  { title: "mytickets", description: "Your open tickets" },
] as const;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The Application ID URI Teams single sign-on needs on the sign-in app (proposal C). */
export function applicationIdUri(internetUrl: string, signInClientId: string): string {
  return `api://${new URL(internetUrl).host}/${signInClientId}`;
}

export function teamsManifest(m: ManifestInput) {
  const url = m.internetUrl.replace(/\/$/, "");
  const host = new URL(url).host;
  return {
    $schema: MANIFEST_SCHEMA,
    manifestVersion: "1.19",
    version: m.version,
    id: m.botAppId,
    developer: {
      name: cut(m.appName, 32),
      websiteUrl: `${url}/`,
      privacyUrl: `${url}/`,
      termsOfUseUrl: `${url}/`,
    },
    name: { short: cut(m.appName, 30), full: cut(m.appName, 100) },
    description: {
      short: "Get help from IT, follow your tickets and approve requests.",
      full:
        "Report a problem or ask IT for something, see where your tickets are up to and reply to IT, " +
        "and approve requests and changes when you're the approver. The IT Hub tab has the same portal " +
        "as the browser: Get help, Request something and My tickets.",
    },
    icons: { color: "color.png", outline: "outline.png" },
    accentColor: ACCENT,
    bots: [
      {
        botId: m.botAppId,
        scopes: ["personal", "team"],
        isNotificationOnly: false,
        supportsFiles: false,
        supportsCalling: false,
        supportsVideo: false,
        commandLists: [{ scopes: ["personal"], commands: BOT_COMMANDS.map((c) => ({ ...c })) }],
      },
    ],
    staticTabs: [
      {
        entityId: "ithub",
        name: "IT Hub",
        contentUrl: `${url}/teams/tab`,
        websiteUrl: `${url}/`,
        scopes: ["personal"],
      },
      { entityId: "conversations", scopes: ["personal"] },
      { entityId: "about", scopes: ["personal"] },
    ],
    permissions: ["identity", "messageTeamMembers"],
    validDomains: [host],
    webApplicationInfo: { id: m.signInClientId, resource: applicationIdUri(url, m.signInClientId) },
  };
}

/** The zip a Teams admin uploads. */
export function teamsPackage(m: ManifestInput): Uint8Array {
  return zipSync(
    {
      "manifest.json": strToU8(JSON.stringify(teamsManifest(m), null, 2)),
      "color.png": new Uint8Array(colorIcon()),
      "outline.png": new Uint8Array(outlineIcon()),
    },
    { level: 9 },
  );
}
