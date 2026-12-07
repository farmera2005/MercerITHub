import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import { principalKeysFor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { invalidateEntraSettings, loadEntraSettings } from "@/server/entra";
import { BadRequestError } from "@/server/errors";
import { clearSettingsCache, getSetting } from "@/server/settings";
import { invalidateSiteSettings } from "@/server/site";
import {
  APP_TAG,
  applyEntraAutoSetup,
  assignEntraRoles,
  listEntraGroups,
  pollEntraAutoSetup,
  startEntraAutoSetup,
} from "./entra-autosetup";

/** "Set it up for me" for Microsoft sign-in (decision 43) against the Graph stand-in. */
const PORT = 4523;
const URL_ = `http://localhost:${PORT}`;
const TENANT = "11111111-2222-4333-8444-555555555555";
const BASE = "https://ithub.mercer.example";
let proc: ChildProcess;
let admin: Actor;

type StandinApp = {
  id: string;
  appId: string;
  tags?: string[];
  web: { redirectUris: string[] };
  appRoles: Array<{ value: string; id: string }>;
  optionalClaims: { idToken: Array<{ name: string }> };
  requiredResourceAccess: Array<{ resourceAppId: string; resourceAccess: Array<{ id: string; type: string }> }>;
  passwordCredentials: Array<{ keyId: string }>;
  identifierUris?: string[];
  api?: {
    requestedAccessTokenVersion?: number;
    oauth2PermissionScopes?: Array<{ id: string; value: string; isEnabled: boolean }>;
    preAuthorizedApplications?: Array<{ appId: string; delegatedPermissionIds: string[] }>;
  };
};
const entra = async () =>
  (await (await fetch(`${URL_}/_test/entra`)).json()) as {
    apps: StandinApp[];
    sps: Array<{ id: string; appId: string }>;
    assignments: Array<{ principalId: string; resourceId: string; appRoleId: string }>;
    grants: Array<{ clientId: string; scope: string }>;
  };
const approve = (body: Record<string, unknown> = {}) =>
  fetch(`${URL_}/_test/device-approve`, { method: "POST", body: JSON.stringify(body) });

function useServerValues(on: boolean) {
  for (const [k, v] of Object.entries({
    ENTRA_TENANT_ID: TENANT,
    ENTRA_CLIENT_ID: "ithub-dev",
    ENTRA_CLIENT_SECRET: "ithub-dev-secret",
  })) {
    if (on) process.env[k] = v;
    else delete process.env[k];
  }
  resetConfigForTests();
  invalidateEntraSettings();
}

beforeAll(async () => {
  process.env.GRAPH_URL = URL_;
  process.env.ENTRA_LOGIN_URL = URL_;
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  useServerValues(false);
  proc = spawn(process.execPath, ["docker/dev/graph/server.mjs"], {
    env: { ...process.env, GRAPH_PORT: String(PORT) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`${URL_}/healthz`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) break;
    await new Promise((r) => setTimeout(r, 100));
  }
}, 30_000);
afterAll(() => proc?.kill());

beforeEach(async () => {
  useServerValues(false);
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  invalidateSiteSettings();
  await fetch(`${URL_}/_test/reset`, { method: "POST" });
  const u = await db.user.create({ data: { email: "ada@ithub.test", name: "Ada", roles: ["ADMIN"] } });
  admin = {
    kind: "user",
    userId: u.id,
    displayName: "Ada",
    roles: ["REQUESTER", "ADMIN"],
    groupIds: [],
    principalKeys: principalKeysFor(["REQUESTER", "ADMIN"], []),
  };
});

/** The admin signs in at microsoft.com/devicelogin (the stand-in approves it). */
async function signIn(as = "admin@ithub.test", baseUrl = BASE) {
  const start = await startEntraAutoSetup(admin, baseUrl);
  expect(start.userCode).toMatch(/^[A-Z0-9]{8}$/);
  expect(start.verificationUri).toBe("https://microsoft.com/devicelogin");
  expect(await pollEntraAutoSetup(admin)).toEqual({ state: "waiting" });
  await approve({ account: as });
  return pollEntraAutoSetup(admin);
}

describe("Set it up for me", () => {
  it("registers the app, consents, makes a secret and saves it all, from one admin sign-in", async () => {
    expect(await signIn()).toEqual({ state: "signed-in", account: "admin@ithub.test", tenantId: TENANT });
    const r = await applyEntraAutoSetup(admin);
    // Teams sign-on waits for remote access (its own test below).
    expect(r.steps.filter((s) => s.status !== "ok").map((s) => s.name)).toEqual(["Teams sign-on for the tab"]);
    expect(r.steps.map((s) => s.name)).toContain("Register the app");

    const e = await entra();
    const app = e.apps.find((a) => a.appId === r.appId)!;
    expect(app.tags).toContain(APP_TAG);
    expect(app.web.redirectUris).toEqual([`${BASE}/api/auth/callback/entra`, `${BASE}/api/email/connect/callback`]);
    expect(app.appRoles.map((x) => x.value).sort()).toEqual(["Admin", "Agent", "Approver", "KnowledgeManager"]);
    expect(app.optionalClaims.idToken.map((c) => c.name)).toEqual(["acct", "email"]);
    const graph = app.requiredResourceAccess.find((x) => x.resourceAppId === "00000003-0000-0000-c000-000000000000")!;
    expect(graph.resourceAccess.filter((x) => x.type === "Role")).toHaveLength(2);
    expect(graph.resourceAccess.filter((x) => x.type === "Scope").length).toBeGreaterThanOrEqual(10);
    const sp = e.sps.find((x) => x.appId === r.appId)!;
    expect(e.assignments.filter((a) => a.principalId === sp.id)).toHaveLength(2); // User.Read.All, GroupMember.Read.All
    expect(e.grants.find((g) => g.clientId === sp.id)!.scope).toContain("Mail.ReadWrite.Shared");
    expect(app.passwordCredentials).toHaveLength(1);

    // Saved like the manual steps' "Save and check".
    clearSettingsCache();
    invalidateEntraSettings();
    const s = await loadEntraSettings();
    expect(s).toMatchObject({ tenantId: TENANT, clientId: r.appId, source: { clientSecret: "app" } });
    expect(s.clientSecret).toMatch(/^standin-secret-/);
    expect(await getSetting("entra.secretExpiresAt")).toMatch(/^\d{4}-/);
    const audits = await db.auditEvent.findMany({ where: { action: "entra.autosetup" } });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain(s.clientSecret!);
  });

  it("run again, it updates the same app and replaces its own secret", async () => {
    await signIn();
    const first = await applyEntraAutoSetup(admin);
    await signIn();
    const second = await applyEntraAutoSetup(admin);
    expect(second.appId).toBe(first.appId);
    expect(second.steps.map((s) => s.name)).toContain("Update the app registration");
    const e = await entra();
    expect(e.apps.filter((a) => a.tags?.includes(APP_TAG))).toHaveLength(1);
    const app = e.apps.find((a) => a.appId === first.appId)!;
    expect(app.passwordCredentials).toHaveLength(1); // the previous one was removed
    expect(app.web.redirectUris).toHaveLength(2);
    const sp = e.sps.find((x) => x.appId === first.appId)!;
    expect(e.assignments.filter((a) => a.principalId === sp.id)).toHaveLength(2); // not twice
  });

  it("brings the app set on the server up to date, and leaves the server's secret alone", async () => {
    useServerValues(true);
    await signIn();
    const r = await applyEntraAutoSetup(admin);
    expect(r.appId).toBe("ithub-dev");
    expect(r.steps.find((s) => s.name === "Client secret")).toMatchObject({ status: "skipped" });
    const app = (await entra()).apps.find((a) => a.appId === "ithub-dev")!;
    expect(app.web.redirectUris).toContain(`${BASE}/api/auth/callback/entra`);
    expect(app.passwordCredentials).toHaveLength(0);
  });

  it("adds the internet address's redirect addresses when remote access is on (decision 44)", async () => {
    for (const [key, value] of Object.entries({
      "tunnel.enabled": true,
      "tunnel.host": "hub.example.net",
    }))
      await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    invalidateSiteSettings();
    await signIn();
    const r = await applyEntraAutoSetup(admin);
    const app = (await entra()).apps.find((a) => a.appId === r.appId)!;
    expect(app.web.redirectUris).toEqual([
      `${BASE}/api/auth/callback/entra`,
      `${BASE}/api/email/connect/callback`,
      "https://hub.example.net/api/auth/callback/entra",
      "https://hub.example.net/api/email/connect/callback",
    ]);
  });

  it("with remote access on, sets up Teams sign-on for the tab; run again, it changes nothing there", async () => {
    for (const [key, value] of Object.entries({ "tunnel.enabled": true, "tunnel.host": "hub.example.net" }))
      await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    invalidateSiteSettings();
    await signIn();
    const r = await applyEntraAutoSetup(admin);
    expect(r.steps).toContainEqual({
      name: "Teams sign-on for the tab",
      status: "ok",
      detail: `api://hub.example.net/${r.appId}`,
    });
    const app = (await entra()).apps.find((a) => a.appId === r.appId)!;
    expect(app.identifierUris).toEqual([`api://hub.example.net/${r.appId}`]);
    expect(app.api?.requestedAccessTokenVersion).toBe(2);
    const scope = app.api!.oauth2PermissionScopes!.find((x) => x.value === "access_as_user")!;
    expect(scope.isEnabled).toBe(true);
    expect(app.api!.preAuthorizedApplications).toEqual([
      { appId: "1fec8e78-bce4-4aaf-ab1b-5451cc387264", delegatedPermissionIds: [scope.id] },
      { appId: "5e3ce6c0-2b1f-4285-8d4b-75ee78787346", delegatedPermissionIds: [scope.id] },
    ]);

    await signIn();
    await applyEntraAutoSetup(admin);
    const again = (await entra()).apps.find((a) => a.appId === r.appId)!;
    expect(again.identifierUris).toEqual(app.identifierUris);
    expect(again.api).toEqual(app.api);
  });

  it("without remote access, leaves Teams sign-on for later", async () => {
    await signIn();
    const r = await applyEntraAutoSetup(admin);
    expect(r.steps.find((x) => x.name === "Teams sign-on for the tab")).toMatchObject({ status: "skipped" });
    expect((await entra()).apps.find((a) => a.appId === r.appId)!.identifierUris).toBeUndefined();
  });

  it("works from a plain-http office address once remote access is on: sign-in happens at the internet address", async () => {
    await expect(startEntraAutoSetup(admin, "http://10.20.0.5")).rejects.toThrow(/remote access/);
    for (const [key, value] of Object.entries({ "tunnel.enabled": true, "tunnel.host": "hub.example.net" }))
      await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    invalidateSiteSettings();
    await signIn("admin@ithub.test", "http://10.20.0.5");
    const r = await applyEntraAutoSetup(admin);
    const app = (await entra()).apps.find((a) => a.appId === r.appId)!;
    // Microsoft refuses http:// redirect addresses, so only the internet address's are registered.
    expect(app.web.redirectUris).toEqual([
      "https://hub.example.net/api/auth/callback/entra",
      "https://hub.example.net/api/email/connect/callback",
    ]);
  });

  it("explains when the account isn't allowed to register apps", async () => {
    await signIn("riley@ithub.test");
    const r = await applyEntraAutoSetup(admin);
    const failed = r.steps.find((s) => s.status === "failed")!;
    expect(failed.detail).toMatch(/Global Administrator/);
    clearSettingsCache();
    invalidateEntraSettings();
    expect((await loadEntraSettings()).clientId).toBeUndefined();
  });

  it("needs an https address (Microsoft's rule), and stops on a declined sign-in", async () => {
    await expect(startEntraAutoSetup(admin, "http://10.20.0.5")).rejects.toBeInstanceOf(BadRequestError);
    await startEntraAutoSetup(admin, BASE);
    await approve({ decline: true });
    expect(await pollEntraAutoSetup(admin)).toEqual({ state: "failed", message: "The sign-in was declined." });
  });

  it("gives the chosen groups their roles", async () => {
    await signIn();
    const r = await applyEntraAutoSetup(admin);
    const groups = await listEntraGroups(admin, "");
    expect(groups.map((g) => g.displayName)).toContain("IT Staff");
    const staff = groups.find((g) => g.displayName === "IT Staff")!;
    const admins = groups.find((g) => g.displayName === "IT Admins")!;
    expect(await assignEntraRoles(admin, { roles: { Agent: [staff.id], Admin: [admins.id] } })).toEqual({ added: 2 });
    expect(await assignEntraRoles(admin, { roles: { Agent: [staff.id] } })).toEqual({ added: 0 });
    const e = await entra();
    const sp = e.sps.find((x) => x.appId === r.appId)!;
    expect(
      e.assignments
        .filter((a) => a.resourceId === sp.id)
        .map((a) => a.principalId)
        .sort(),
    ).toEqual([staff.id, admins.id].sort());
    expect((await listEntraGroups(admin, "admins")).map((g) => g.displayName)).toEqual(["IT Admins"]);
  });
});
