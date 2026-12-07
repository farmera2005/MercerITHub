import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { APP_ROLE_MAP } from "@/features/integrations/entra/claims";
import { applicationIdUri, TAB_SCOPE, TEAMS_CLIENT_IDS } from "@/features/integrations/teams/sign-on";
import { CONNECT_CALLBACK_PATH, MAIL_SCOPES } from "@/features/tickets/email/connection";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan } from "@/server/authz";
import { config } from "@/server/config";
import { loadSiteSettings } from "@/server/site";
import { decrypt, encrypt } from "@/server/crypto";
import { db } from "@/server/db";
import { invalidateEntraSettings, loadEntraSettings } from "@/server/entra";
import { BadRequestError } from "@/server/errors";
import { logger } from "@/server/logger";
import { afterCommit, mutate } from "@/server/mutate";
import { clearSettingsCache, getSetting, writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";

/**
 * "Set it up for me" for Microsoft sign-in (decision 43): an Admin signs in once with a Microsoft
 * admin account, and IT Hub does the app registration steps itself through Graph: the app (redirect
 * addresses, app roles, the acct and email claims, permissions), its service principal, admin
 * consent, a client secret, and optionally which groups get each role. Then it saves the tenant ID,
 * client ID and secret, as the manual steps would.
 *
 * IT Hub has no app of its own in the tenant yet, so the sign-in uses Microsoft's public "Microsoft
 * Graph Command Line Tools" client (the one Graph PowerShell uses) with the device code flow: the
 * Admin enters a short code at microsoft.com/devicelogin. The admin's token lives only for this
 * setup (encrypted, about an hour) and is never used for anything else.
 */

/** Microsoft Graph Command Line Tools: Microsoft's public client for admin scripts. */
export const GRAPH_CLI_CLIENT_ID = "14d82eec-204b-4c2f-b7e8-296a70dab67e";
/** Microsoft Graph itself. */
const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";
/** Marks the app registration as IT Hub's, so a second run finds it. */
export const APP_TAG = "ithub-app";

const SETUP_SCOPES = [
  "Application.ReadWrite.All",
  "AppRoleAssignment.ReadWrite.All",
  "DelegatedPermissionGrant.ReadWrite.All",
  "Group.Read.All",
  "User.Read",
]
  .map((s) => `https://graph.microsoft.com/${s}`)
  .concat(["openid", "profile"])
  .join(" ");

/** What the app needs from Graph (entra-app-registration.md §5 and §9a). */
const DELEGATED = MAIL_SCOPES.split(" ").concat(["openid", "profile", "email", "offline_access", "User.Read"]);
const APPLICATION = ["User.Read.All", "GroupMember.Read.All"];

const APP_ROLES: Array<{ value: string; displayName: string; description: string }> = [
  { value: "Agent", displayName: "Agent", description: "IT staff: work tickets, edit permitted docs, all AI features" },
  { value: "Approver", displayName: "Approver", description: "Approve or reject service requests and changes" },
  {
    value: "KnowledgeManager",
    displayName: "Knowledge Manager",
    description: "Approve KB drafts and page edits; manage shelves, books, templates, tags",
  },
  { value: "Admin", displayName: "Admin", description: "Settings, SLAs, integrations, roles, audit log" },
];
if (APP_ROLES.some((r) => !(r.value in APP_ROLE_MAP))) throw new Error("App roles out of step with APP_ROLE_MAP");

// ── the setup session (one at a time, for the Admin who started it)

const STATE_KEY = "entra.autosetup";
const Session = z.object({
  byUserId: z.string(),
  baseUrl: z.string(),
  deviceCode: z.string(),
  userCode: z.string(),
  verificationUri: z.string(),
  interval: z.number(),
  expiresAt: z.number(),
  tenant: z.string(),
  token: z.string().optional(),
  tokenExpiresAt: z.number().optional(),
  account: z.string().optional(),
  tenantId: z.string().optional(),
  /** After the app is set up: what the role step needs. */
  spId: z.string().optional(),
  roleIds: z.record(z.string(), z.string()).optional(),
});
type Session = z.infer<typeof Session>;

async function loadSession(actor: Actor): Promise<Session | null> {
  const row = await db.systemState.findUnique({ where: { key: STATE_KEY } });
  const blob = (row?.value as { data?: string } | null)?.data;
  if (!blob) return null;
  try {
    const s = Session.parse(JSON.parse(decrypt(blob)));
    return s.byUserId === actor.userId ? s : null;
  } catch {
    return null;
  }
}

/** The session is the Admin's own setup progress (like a draft), not a configuration change: not audited. */
async function saveSession(s: Session | null) {
  if (!s) {
    await db.systemState.deleteMany({ where: { key: STATE_KEY } });
    return;
  }
  const value = { data: encrypt(JSON.stringify(s)) };
  await db.systemState.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value }, update: { value } });
}

const loginUrl = () => config().ENTRA_LOGIN_URL.replace(/\/$/, "");
const graphUrl = () => `${config().GRAPH_URL.replace(/\/$/, "")}/v1.0`;

/** The addresses Microsoft sends people back to: sign-in, and signing in to the mailbox. */
export function redirectUris(baseUrl: string) {
  return [new URL("/api/auth/callback/entra", baseUrl).href, new URL(CONNECT_CALLBACK_PATH, baseUrl).href];
}

/** Entra takes only https:// redirect addresses, or http://localhost. */
export const addressAccepted = (baseUrl: string) => {
  try {
    const u = new URL(baseUrl);
    return u.protocol === "https:" || u.hostname === "localhost";
  } catch {
    return false;
  }
};

// ── step 1: sign in with the device code

export interface AutoSetupStart {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  interval: number;
}

export async function startEntraAutoSetup(actor: Actor, baseUrl: string): Promise<AutoSetupStart> {
  assertCan(actor, "admin.settings");
  // With remote access on, Microsoft sign-in uses the internet address, which is always HTTPS.
  if (!addressAccepted(baseUrl) && !(await loadSiteSettings()).internetUrl)
    throw new BadRequestError(
      "Microsoft only accepts an https:// address for sign-in. Set up HTTPS first (Admin → Address and HTTPS), or remote access (Admin → Remote access).",
    );
  const s = await loadEntraSettings();
  // A tenant set on the server is the one to set up; otherwise whichever the admin signs in to.
  const tenant = s.source.tenantId === "server" && s.tenantId ? s.tenantId : "organizations";
  const res = await fetch(`${loginUrl()}/${tenant}/oauth2/v2.0/devicecode`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: GRAPH_CLI_CLIENT_ID, scope: SETUP_SCOPES }),
    signal: AbortSignal.timeout(15_000),
  }).catch((err: unknown) => {
    throw new BadRequestError(
      `Microsoft couldn't be reached (${(err as Error).message}). Check the firewall allows login.microsoftonline.com.`,
    );
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok)
    throw new BadRequestError(
      `Microsoft refused to start the sign-in: ${String(body.error_description ?? res.status).split("\n")[0]}`,
    );
  const d = z
    .object({
      device_code: z.string(),
      user_code: z.string(),
      verification_uri: z.string(),
      expires_in: z.number(),
      interval: z.number().default(5),
    })
    .parse(body);
  const start: AutoSetupStart = {
    userCode: d.user_code,
    verificationUri: d.verification_uri,
    expiresAt: Date.now() + d.expires_in * 1000,
    interval: d.interval,
  };
  await saveSession({
    byUserId: actor.userId,
    baseUrl,
    deviceCode: d.device_code,
    userCode: d.user_code,
    verificationUri: d.verification_uri,
    interval: d.interval,
    expiresAt: start.expiresAt,
    tenant,
  });
  return start;
}

export type AutoSetupPoll =
  | { state: "waiting" }
  | { state: "signed-in"; account: string; tenantId: string }
  | { state: "failed"; message: string };

/** Asks Microsoft whether the Admin has finished signing in yet. */
export async function pollEntraAutoSetup(actor: Actor): Promise<AutoSetupPoll> {
  assertCan(actor, "admin.settings");
  const s = await loadSession(actor);
  if (!s) return { state: "failed", message: "Start again: the sign-in wasn't found." };
  if (s.token && s.account && s.tenantId) return { state: "signed-in", account: s.account, tenantId: s.tenantId };
  if (Date.now() > s.expiresAt) {
    await saveSession(null);
    return { state: "failed", message: "The code expired before anyone signed in. Start again." };
  }
  const res = await fetch(`${loginUrl()}/${s.tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: GRAPH_CLI_CLIENT_ID,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: s.deviceCode,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const error = String(body.error ?? "");
    if (error === "authorization_pending" || error === "slow_down") return { state: "waiting" };
    await saveSession(null);
    const description = String(body.error_description ?? "").split("\n")[0];
    return {
      state: "failed",
      message:
        error === "authorization_declined"
          ? "The sign-in was declined."
          : error === "expired_token"
            ? "The code expired before anyone signed in. Start again."
            : /AADSTS53003|AADSTS50105|blocked|Conditional Access/i.test(description)
              ? `Your organization's sign-in policies blocked this way of signing in (${description}). Use the manual steps below instead.`
              : `Microsoft refused the sign-in: ${description || error || res.status}`,
    };
  }
  const t = z.object({ access_token: z.string(), expires_in: z.number() }).parse(body);
  const g = graph(t.access_token);
  const [me, org] = await Promise.all([
    g.get<{ userPrincipalName?: string; mail?: string }>("/me?$select=userPrincipalName,mail"),
    g.get<{ value: Array<{ id: string }> }>("/organization?$select=id"),
  ]);
  const tenantId = org?.value[0]?.id ?? "";
  const account = (me?.userPrincipalName ?? me?.mail ?? "").toLowerCase();
  await saveSession({
    ...s,
    token: t.access_token,
    tokenExpiresAt: Date.now() + t.expires_in * 1000,
    account,
    tenantId,
  });
  return { state: "signed-in", account, tenantId };
}

export async function cancelEntraAutoSetup(actor: Actor) {
  assertCan(actor, "admin.settings");
  if (await loadSession(actor)) await saveSession(null);
}

// ── Graph, as the signed-in admin

class GraphCallError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

function graph(token: string) {
  async function call<T>(method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<T | null> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${graphUrl()}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body ? { "content-type": "application/json" } : {}),
          ...(path.includes("$search") ? { ConsistencyLevel: "eventual" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after") ?? 2 ** attempt) * 1000));
        continue;
      }
      if (res.status === 404 && method === "GET") return null;
      if (res.status === 204) return null;
      const json = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      if (!res.ok && !okStatuses.includes(res.status)) {
        throw new GraphCallError(
          json?.error?.message ?? `Graph ${method} ${path.split("?")[0]} answered HTTP ${res.status}`,
          res.status,
          json?.error?.code,
        );
      }
      return json as T;
    }
  }
  return {
    get: <T>(path: string) => call<T>("GET", path),
    post: <T>(path: string, body: unknown) => call<T>("POST", path, body),
    patch: (path: string, body: unknown) => call<unknown>("PATCH", path, body),
  };
}

/** A new app takes a few seconds to reach every part of Entra: try again a few times. */
async function eventually<T>(fn: () => Promise<T>, tries = 8): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const status = (err as GraphCallError).status;
      if (i >= tries - 1 || !(status === 400 || status === 404)) throw err;
      await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** i, 8000)));
    }
  }
}

// ── step 2: set up the app

export interface AutoSetupStep {
  name: string;
  status: "ok" | "skipped" | "failed";
  detail?: string;
}

const GraphSp = z.object({
  id: z.string(),
  appRoles: z.array(z.object({ id: z.string(), value: z.string().nullish() })),
  oauth2PermissionScopes: z.array(z.object({ id: z.string(), value: z.string().nullish() })),
});

const App = z.object({
  id: z.string(),
  appId: z.string(),
  web: z.object({ redirectUris: z.array(z.string()).default([]) }).nullish(),
  appRoles: z
    .array(
      z.object({
        id: z.string(),
        value: z.string().nullish(),
        displayName: z.string().nullish(),
        description: z.string().nullish(),
        isEnabled: z.boolean().nullish(),
        allowedMemberTypes: z.array(z.string()).nullish(),
      }),
    )
    .default([]),
  optionalClaims: z
    .object({ idToken: z.array(z.object({ name: z.string() }).passthrough()).nullish() })
    .passthrough()
    .nullish(),
  requiredResourceAccess: z
    .array(
      z.object({
        resourceAppId: z.string(),
        resourceAccess: z.array(z.object({ id: z.string(), type: z.string() })),
      }),
    )
    .default([]),
  tags: z.array(z.string()).nullish(),
  identifierUris: z.array(z.string()).nullish(),
  api: z
    .object({
      oauth2PermissionScopes: z
        .array(z.object({ id: z.string(), value: z.string().nullish() }).passthrough())
        .nullish(),
      preAuthorizedApplications: z
        .array(z.object({ appId: z.string(), delegatedPermissionIds: z.array(z.string()) }))
        .nullish(),
    })
    .passthrough()
    .nullish(),
});
type App = z.infer<typeof App>;

/**
 * Teams single sign-on for the tab (PLAN.md §13.1 C): the Application ID URI at the internet
 * address, the access_as_user scope, and Teams' apps pre-authorized for it. Two calls: Entra takes
 * a pre-authorization only for a scope the app already has.
 */
async function setUpTabSignOn(g: ReturnType<typeof graph>, appObjectId: string, appId: string, internetUrl: string) {
  const app = App.parse(await g.get(`/applications/${appObjectId}`));
  const uri = applicationIdUri(internetUrl, appId);
  const scopes = app.api?.oauth2PermissionScopes ?? [];
  // An existing scope is left as it is: Entra won't change an enabled one.
  const scope = scopes.find((x) => x.value === TAB_SCOPE) ?? {
    id: randomUUID(),
    value: TAB_SCOPE,
    type: "User",
    isEnabled: true,
    adminConsentDisplayName: "Use IT Hub in Teams",
    adminConsentDescription: "Lets Teams sign people in to IT Hub's tab as themselves.",
    userConsentDisplayName: "Use IT Hub in Teams",
    userConsentDescription: "Lets Teams sign you in to IT Hub's tab.",
  };
  const api = {
    requestedAccessTokenVersion: 2,
    oauth2PermissionScopes: [...scopes.filter((x) => x.value !== TAB_SCOPE), scope],
  };
  await g.patch(`/applications/${appObjectId}`, {
    identifierUris: [...new Set([...(app.identifierUris ?? []), uri])],
    api,
  });
  const others = (app.api?.preAuthorizedApplications ?? []).filter((p) => !TEAMS_CLIENT_IDS.includes(p.appId));
  await g.patch(`/applications/${appObjectId}`, {
    api: {
      ...api,
      preAuthorizedApplications: [
        ...others,
        ...TEAMS_CLIENT_IDS.map((id) => ({ appId: id, delegatedPermissionIds: [scope.id] })),
      ],
    },
  });
  return uri;
}

/**
 * Does the app registration steps with the signed-in admin's token, creating the app or bringing
 * IT Hub's existing one up to date, then saves the tenant ID, client ID and secret.
 */
export async function applyEntraAutoSetup(actor: Actor): Promise<{ steps: AutoSetupStep[]; appId: string }> {
  assertCan(actor, "admin.settings");
  const s = await loadSession(actor);
  if (!s?.token || !s.tenantId) throw new BadRequestError("Sign in with the Microsoft admin account first.");
  if ((s.tokenExpiresAt ?? 0) < Date.now() + 60_000) {
    await saveSession(null);
    throw new BadRequestError("The admin sign-in has expired. Start again.");
  }
  invalidateEntraSettings();
  const current = await loadEntraSettings();
  if (current.source.tenantId === "server" && current.tenantId && current.tenantId !== s.tenantId)
    throw new BadRequestError(
      `This server is set up for tenant ${current.tenantId}, but ${s.account} is in ${s.tenantId}. Sign in with an admin of that tenant.`,
    );

  const g = graph(s.token);
  const steps: AutoSetupStep[] = [];
  const step = (name: string, status: AutoSetupStep["status"], detail?: string) => steps.push({ name, status, detail });

  try {
    // Microsoft Graph's own service principal: the ids of the permissions to ask for.
    const graphSp = GraphSp.parse(
      await g.get(`/servicePrincipals(appId='${GRAPH_APP_ID}')?$select=id,appRoles,oauth2PermissionScopes`),
    );
    const scopeId = (v: string) => {
      const x = graphSp.oauth2PermissionScopes.find((p) => p.value === v);
      if (!x) throw new Error(`Microsoft Graph has no delegated permission ${v}`);
      return x.id;
    };
    const roleId = (v: string) => {
      const x = graphSp.appRoles.find((p) => p.value === v);
      if (!x) throw new Error(`Microsoft Graph has no application permission ${v}`);
      return x.id;
    };
    // openid, profile, email and offline_access are OpenID scopes Graph also lists.
    const delegated = [...new Set(DELEGATED)].map((v) => ({ id: scopeId(v), type: "Scope" }));
    const application = APPLICATION.map((v) => ({ id: roleId(v), type: "Role" }));

    // The app: the one this server is set to, else IT Hub's (by its tag), else a new one.
    let app: App | null = null;
    if (current.clientId) {
      const found = await g.get(`/applications(appId='${current.clientId}')`);
      if (found) app = App.parse(found);
      else if (current.source.clientId === "server")
        throw new BadRequestError(
          `The client ID set on the server (${current.clientId}) isn't an app in this tenant. Remove it from the server's settings, or sign in to the right tenant.`,
        );
    }
    if (!app) {
      const list = await g.get<{ value: unknown[] }>(`/applications?$filter=tags/any(t:t eq '${APP_TAG}')`);
      if (list?.value[0]) app = App.parse(list.value[0]);
    }

    // The address the Admin is at and, with remote access on, the internet address, where Microsoft
    // sign-in happens (decision 44); each only if Microsoft accepts it (https).
    const internetUrl = (await loadSiteSettings()).internetUrl;
    const ours = [
      ...new Set(
        [s.baseUrl, internetUrl].filter((u): u is string => !!u && addressAccepted(u)).flatMap((u) => redirectUris(u)),
      ),
    ];
    const redirects = [...new Set([...(app?.web?.redirectUris ?? []), ...ours])];
    const roles = [
      ...(app?.appRoles ?? []).filter((r) => !APP_ROLES.some((x) => x.value === r.value)),
      ...APP_ROLES.map((r) => {
        const existing = app?.appRoles.find((x) => x.value === r.value);
        return {
          id: existing?.id ?? randomUUID(),
          value: r.value,
          displayName: existing?.displayName ?? r.displayName,
          description: existing?.description ?? r.description,
          isEnabled: true,
          allowedMemberTypes: ["User"],
        };
      }),
    ];
    const idClaims = app?.optionalClaims?.idToken ?? [];
    const optionalClaims = {
      ...(app?.optionalClaims ?? {}),
      idToken: [
        ...idClaims.filter((c) => c.name !== "acct" && c.name !== "email"),
        { name: "acct", essential: false },
        { name: "email", essential: false },
      ],
    };
    const otherResources = (app?.requiredResourceAccess ?? []).filter((r) => r.resourceAppId !== GRAPH_APP_ID);
    const graphAccess = app?.requiredResourceAccess.find((r) => r.resourceAppId === GRAPH_APP_ID)?.resourceAccess ?? [];
    const access = [...graphAccess];
    for (const a of [...delegated, ...application])
      if (!access.some((x) => x.id === a.id && x.type === a.type)) access.push(a);
    const body = {
      signInAudience: "AzureADMyOrg",
      tags: [...new Set([...(app?.tags ?? []), APP_TAG])],
      web: {
        redirectUris: redirects,
        implicitGrantSettings: { enableIdTokenIssuance: false, enableAccessTokenIssuance: false },
      },
      appRoles: roles,
      optionalClaims,
      requiredResourceAccess: [...otherResources, { resourceAppId: GRAPH_APP_ID, resourceAccess: access }],
    };
    if (app) {
      await g.patch(`/applications/${app.id}`, body);
      step("Update the app registration", "ok", `${config().APP_NAME} (${app.appId})`);
    } else {
      app = App.parse(await g.post("/applications", { displayName: config().APP_NAME, ...body }));
      step("Register the app", "ok", `${config().APP_NAME} (${app.appId})`);
    }
    step("Redirect addresses", "ok", ours.join(", "));
    step("App roles", "ok", APP_ROLES.map((r) => r.value).join(", "));
    step("Optional claims (acct, email)", "ok");
    const appId = app.appId;
    const appObjectId = app.id;
    if (internetUrl) step("Teams sign-on for the tab", "ok", await setUpTabSignOn(g, appObjectId, appId, internetUrl));
    else
      step("Teams sign-on for the tab", "skipped", "Needs remote access: Teams opens the tab at the internet address.");

    // Its service principal (the enterprise application).
    let sp = await eventually(async () => g.get<{ id: string }>(`/servicePrincipals(appId='${appId}')?$select=id`));
    if (!sp) sp = await eventually(async () => g.post<{ id: string }>("/servicePrincipals", { appId }));
    const spId = sp!.id;
    step("Enterprise application", "ok");

    // Admin consent: application permissions are role assignments on Graph...
    const assigned = await g.get<{ value: Array<{ appRoleId: string; resourceId: string }> }>(
      `/servicePrincipals/${spId}/appRoleAssignments`,
    );
    for (const a of application) {
      if (assigned?.value.some((x) => x.appRoleId === a.id && x.resourceId === graphSp.id)) continue;
      await eventually(() =>
        g.post(`/servicePrincipals/${graphSp.id}/appRoleAssignedTo`, {
          principalId: spId,
          resourceId: graphSp.id,
          appRoleId: a.id,
        }),
      );
    }
    // ...and delegated ones a tenant-wide grant.
    const scope = [...new Set(DELEGATED)].join(" ");
    const grants = await g.get<{ value: Array<{ id: string; resourceId: string; scope: string }> }>(
      `/oauth2PermissionGrants?$filter=clientId eq '${spId}' and consentType eq 'AllPrincipals'`,
    );
    const grant = grants?.value.find((x) => x.resourceId === graphSp.id);
    if (grant) {
      const merged = [...new Set([...grant.scope.split(" ").filter(Boolean), ...scope.split(" ")])].join(" ");
      if (merged !== grant.scope) await g.patch(`/oauth2PermissionGrants/${grant.id}`, { scope: merged });
    } else {
      await eventually(() =>
        g.post("/oauth2PermissionGrants", {
          clientId: spId,
          consentType: "AllPrincipals",
          resourceId: graphSp.id,
          scope,
        }),
      );
    }
    step(
      "Permissions and admin consent",
      "ok",
      [
        ...APPLICATION.map((x) => `${x} (application)`),
        ...[...new Set(DELEGATED)].filter((x) => /\./.test(x)).map((x) => `${x} (delegated)`),
      ].join(", "),
    );

    // A client secret, unless the server provides one.
    let secret: { text: string; keyId: string; expires: string } | null = null;
    if (current.source.clientSecret === "server") {
      step("Client secret", "skipped", "Set on the server (a Docker secret); IT Hub didn't create one.");
    } else {
      const end = new Date(Date.now() + 730 * 86_400_000).toISOString();
      const created = z.object({ secretText: z.string(), keyId: z.string(), endDateTime: z.string() }).parse(
        await eventually(() =>
          g.post(`/applications/${appObjectId}/addPassword`, {
            passwordCredential: { displayName: `IT Hub ${new Date().toISOString().slice(0, 10)}`, endDateTime: end },
          }),
        ),
      );
      secret = { text: created.secretText, keyId: created.keyId, expires: created.endDateTime };
      step(
        "Client secret",
        "ok",
        `Valid until ${created.endDateTime.slice(0, 10)}. Run this setup again before then to replace it.`,
      );
    }

    // Save, as the manual steps' "Save and check" would.
    const previousKey = await getSetting("entra.secretKeyId");
    await mutate(actor, async (tx) => {
      if (current.source.tenantId !== "server") await writeSetting(tx, actor, "entra.tenantId", s.tenantId!);
      if (current.source.clientId !== "server") await writeSetting(tx, actor, "entra.clientId", appId);
      if (secret) {
        await setStoredSecret(tx, actor, "entra_client_secret", secret.text);
        await writeSetting(tx, actor, "entra.secretKeyId", secret.keyId);
        await writeSetting(tx, actor, "entra.secretExpiresAt", secret.expires);
      }
      await audit(tx, {
        action: "entra.autosetup",
        entityType: "setting",
        entityId: "entra.clientId",
        summary: `Microsoft sign-in set up automatically by ${s.account} (app ${appId})`,
        after: { tenantId: s.tenantId, appId, steps: steps.map((x) => `${x.name}: ${x.status}`) },
      });
      afterCommit(() => {
        clearSettingsCache();
        invalidateEntraSettings();
      });
    });
    // The secret IT Hub made last time is no longer needed.
    if (secret && previousKey && previousKey !== secret.keyId) {
      await g
        .post(`/applications/${appObjectId}/removePassword`, { keyId: previousKey })
        .catch((err: unknown) =>
          logger.warn({ err: (err as Error).message }, "couldn't remove the previous client secret"),
        );
    }
    await saveSession({
      ...s,
      spId,
      roleIds: Object.fromEntries(roles.filter((r) => r.value).map((r) => [r.value!, r.id])),
    });
    return { steps, appId };
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    const e = err as GraphCallError;
    logger.warn({ err: e.message, status: e.status, code: e.code }, "automatic Microsoft setup failed");
    step(
      "Finish the setup",
      "failed",
      e.status === 403
        ? `${s.account} isn't allowed to do this (${e.message}). Sign in as a Global Administrator, or as an Application Administrator who is also a Privileged Role Administrator.`
        : e.message,
    );
    return { steps, appId: "" };
  }
}

// ── step 3 (optional): who gets each role

export async function listEntraGroups(actor: Actor, search: string) {
  assertCan(actor, "admin.settings");
  const s = await loadSession(actor);
  if (!s?.token) throw new BadRequestError("Sign in with the Microsoft admin account first.");
  const q = search.trim().replace(/["\\]/g, "");
  const path = q
    ? `/groups?$search="displayName:${q}"&$filter=securityEnabled eq true&$select=id,displayName&$top=25&$count=true`
    : `/groups?$filter=securityEnabled eq true&$select=id,displayName&$top=50`;
  const res = await graph(s.token).get<{ value: Array<{ id: string; displayName: string }> }>(path);
  return (res?.value ?? []).sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export const AssignRolesInput = z.object({
  /** App role value (Agent, Approver, KnowledgeManager, Admin) → group ids. */
  roles: z.record(z.string(), z.array(z.string().min(1)).max(20)),
});

/** Gives each chosen group its app role (the manual §6). */
export async function assignEntraRoles(actor: Actor, raw: z.input<typeof AssignRolesInput>) {
  assertCan(actor, "admin.settings");
  const input = AssignRolesInput.parse(raw);
  const s = await loadSession(actor);
  if (!s?.token || !s.spId || !s.roleIds) throw new BadRequestError("Run the automatic setup first.");
  const g = graph(s.token);
  const existing = await g.get<{ value: Array<{ principalId: string; appRoleId: string }> }>(
    `/servicePrincipals/${s.spId}/appRoleAssignedTo?$top=999`,
  );
  let added = 0;
  for (const [value, groups] of Object.entries(input.roles)) {
    const appRoleId = s.roleIds[value];
    if (!appRoleId) continue;
    for (const principalId of groups) {
      if (existing?.value.some((a) => a.principalId === principalId && a.appRoleId === appRoleId)) continue;
      await g.post(`/servicePrincipals/${s.spId}/appRoleAssignedTo`, { principalId, resourceId: s.spId, appRoleId });
      added++;
    }
  }
  await mutate(actor, async (tx) => {
    await audit(tx, {
      action: "entra.roles_assigned",
      entityType: "setting",
      entityId: "entra.clientId",
      summary: `${added} group role assignment${added === 1 ? "" : "s"} added in Entra by ${s.account}`,
      after: input.roles,
    });
  });
  return { added };
}

/** Ends the setup: the admin's token is forgotten. */
export async function finishEntraAutoSetup(actor: Actor) {
  await cancelEntraAutoSetup(actor);
}
