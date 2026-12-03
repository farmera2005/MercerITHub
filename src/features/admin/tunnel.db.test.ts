import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { testActor } from "../../../tests/actors";
import { assertSameOrigin } from "@/server/api";
import { breakGlassAllowedFor } from "@/server/breakglass-policy";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { BadRequestError, ForbiddenError } from "@/server/errors";
import { clearSettingsCache } from "@/server/settings";
import { invalidateEntraSettings } from "@/server/entra";
import {
  appUrls,
  baseUrlFor,
  invalidateSiteSettings,
  linkUrl,
  loadSiteSettings,
  microsoftSignInElsewhere,
} from "@/server/site";
import { getEmailSetup } from "@/features/tickets/email/setup";
import { getEntraSetup } from "./entra-setup";
import { finishSetup } from "./setup";
import { saveSiteSettings } from "./site-setup";
import { checkTunnel, getTunnelSetup, parseTunnelToken, saveTunnelSettings, setTunnelEnabled } from "./tunnel";
import { noteTunnelVisit, resetTunnelVisitsForTests } from "./tunnel-visits";

/** Remote access through a Cloudflare Tunnel (decision 44). */
const TOKEN = Buffer.from(
  JSON.stringify({
    a: "0123456789abcdef0123456789abcdef",
    t: "11111111-2222-4333-8444-555555555555",
    s: "c2VjcmV0LXNlY3JldC1zZWNyZXQ=",
  }),
).toString("base64");
const COMMAND = `sudo cloudflared service install ${TOKEN}`;

const saved = { ...process.env };
const admin = testActor(["ADMIN"]);
let tunnelDir: string;
let caddyDir: string;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  tunnelDir = mkdtempSync(join(tmpdir(), "ithub-tunnel-"));
  caddyDir = mkdtempSync(join(tmpdir(), "ithub-caddy-"));
  delete process.env.APP_URL;
  (process.env as Record<string, string>).NODE_ENV = "production";
  process.env.TUNNEL_DIR = tunnelDir;
  process.env.CADDY_CONFIG_DIR = caddyDir;
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  resetConfigForTests();
  clearSettingsCache();
  invalidateSiteSettings();
  resetTunnelVisitsForTests();
});

afterEach(() => {
  process.env = { ...saved };
  resetConfigForTests();
});

/** A page request as Caddy's tunnel listener passes it on, with or without Cloudflare Access. */
const viaTunnel = (access?: { email: string }) =>
  new Headers({
    host: "ithub.mercer.example",
    "x-forwarded-for": "203.0.113.9",
    "cf-connecting-ip": "203.0.113.9",
    "cf-ray": "8f0c1a2b3c4d5e6f-LHR",
    ...(access
      ? {
          "cf-access-jwt-assertion": "eyJhbGciOiJSUzI1NiJ9.e30.c2ln",
          "cf-access-authenticated-user-email": access.email,
        }
      : {}),
  });

async function turnOn(extra: Partial<Parameters<typeof saveTunnelSettings>[1]> = {}) {
  return saveTunnelSettings(admin, {
    host: "ithub.mercer.example",
    token: COMMAND,
    enabled: true,
    ...extra,
  });
}

describe("the tunnel token", () => {
  it("is found in the token itself or in the install command Cloudflare shows", () => {
    expect(parseTunnelToken(TOKEN)).toMatchObject({ tunnelId: "11111111-2222-4333-8444-555555555555" });
    expect(parseTunnelToken(COMMAND)?.token).toBe(TOKEN);
    expect(
      parseTunnelToken(`docker run cloudflare/cloudflared:latest tunnel --no-autoupdate run --token ${TOKEN}`)?.token,
    ).toBe(TOKEN);
    expect(parseTunnelToken("eyJub3QtYS10b2tlbi1hdC1hbGwtcmVhbGx5")).toBeUndefined();
    expect(parseTunnelToken("hello")).toBeUndefined();
  });
});

describe("Admin → Remote access", () => {
  it("turning it on needs the token and the internet address, nothing else", async () => {
    await expect(turnOn({ host: "" })).rejects.toThrow(/the internet address/);
    await expect(turnOn({ token: "" })).rejects.toThrow(/the tunnel token/);
    await expect(turnOn({ token: "not a token" })).rejects.toBeInstanceOf(BadRequestError);
    await expect(turnOn({ host: "https://ithub.mercer.example/sign-in" })).resolves.toMatchObject({
      host: "ithub.mercer.example",
    });
    // Saving without turning it on doesn't need them.
    await saveTunnelSettings(admin, { host: "", enabled: false });
    expect((await getTunnelSetup()).enabled).toBe(false);
  });

  it("hands the token to the connector and opens Caddy's tunnel listener; off undoes both", async () => {
    const view = await turnOn();
    expect(view).toMatchObject({
      enabled: true,
      hasToken: true,
      tokenSource: "app",
      tunnelId: "11111111-2222-4333-8444-555555555555",
      internetUrl: "https://ithub.mercer.example",
      serviceUrl: "http://caddy:8080",
      connector: { state: "not-running" }, // no connector writes its status in this test
    });
    const tokenFile = join(tunnelDir, "token");
    expect(readFileSync(tokenFile, "utf8").trim()).toBe(TOKEN);
    expect(statSync(tokenFile).mode & 0o077).toBe(0);
    const caddyfile = readFileSync(join(caddyDir, "Caddyfile"), "utf8");
    expect(caddyfile).toContain("http://:8080 {");
    expect(caddyfile).toContain("@otherHost not host ithub.mercer.example"); // only the internet address
    // Stored encrypted, never in the audit log.
    const row = await db.storedSecret.findUniqueOrThrow({ where: { name: "cloudflare_tunnel_token" } });
    expect(row.valueEncrypted).not.toContain(TOKEN);
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain(TOKEN);
    expect(await db.auditEvent.count({ where: { entityId: "tunnel.enabled" } })).toBe(1);

    await setTunnelEnabled(admin, false);
    expect(existsSync(tokenFile)).toBe(false);
    expect(readFileSync(join(caddyDir, "Caddyfile"), "utf8")).not.toContain("http://:8080 {");
    expect((await getTunnelSetup()).hasToken).toBe(true); // kept, for turning it back on
  });

  it("shows the connector's status as the connector reports it", async () => {
    await turnOn();
    const now = new Date().toISOString();
    writeFileSync(join(tunnelDir, "status.json"), JSON.stringify({ state: "connected", connections: 4, at: now }));
    expect((await getTunnelSetup()).connector).toMatchObject({ state: "connected", connections: 4 });
    writeFileSync(
      join(tunnelDir, "status.json"),
      JSON.stringify({ state: "failed", connections: 0, message: "Unauthorized: Invalid tunnel secret.", at: now }),
    );
    expect((await getTunnelSetup()).connector).toMatchObject({ state: "failed", message: /Invalid tunnel secret/ });
  });
});

describe("visits through the tunnel", () => {
  it("are shown with whether Cloudflare Access signed the visitor in", async () => {
    await turnOn();
    expect((await getTunnelSetup()).lastVisit).toBeUndefined();
    expect((await checkTunnel()).find((c) => c.name === "Visits")).toMatchObject({ status: "skipped" });

    await noteTunnelVisit(new Headers({ host: "ithub.mercer.local", "x-forwarded-for": "10.1.1.1" })); // inside: not a visit
    expect((await getTunnelSetup()).lastVisit).toBeUndefined();

    await noteTunnelVisit(viaTunnel());
    expect((await getTunnelSetup()).lastVisit).toMatchObject({ access: false });
    expect((await checkTunnel()).find((c) => c.name === "Visits")).toMatchObject({
      status: "warning",
      detail: /without a Cloudflare Access sign-in/,
    });

    // Access appearing is recorded at once, not after the minute.
    await noteTunnelVisit(viaTunnel({ email: "riley@ithub.test" }));
    expect((await getTunnelSetup()).lastVisit).toMatchObject({ access: true, email: "riley@ithub.test" });
    expect((await checkTunnel()).find((c) => c.name === "Visits")).toMatchObject({
      status: "ok",
      detail: /signed in with Cloudflare Access \(riley@ithub\.test\)/,
    });
    // Visits aren't configuration changes: nothing is audited.
    expect(await db.auditEvent.count({ where: { entityId: "tunnel.lastSeen" } })).toBe(0);
  });

  it("never get break-glass sign-in, whatever addresses it's allowed from", async () => {
    process.env.BREAKGLASS_ENABLED = "true";
    process.env.BREAKGLASS_ALLOWED_CIDRS = "0.0.0.0/0";
    resetConfigForTests();
    expect(await breakGlassAllowedFor(new Headers({ "x-forwarded-for": "10.1.1.1" }))).toBe(true);
    expect(await breakGlassAllowedFor(viaTunnel())).toBe(false);
    expect(await breakGlassAllowedFor(viaTunnel({ email: "riley@ithub.test" }))).toBe(false);
    expect(await breakGlassAllowedFor(new Headers({ "x-forwarded-for": "10.1.1.1", "cf-ray": "8f0c" }))).toBe(false);
  });
});

describe("the internet address", () => {
  it("is a second address for sign-in, the origin check and links, once setup is finished", async () => {
    await saveSiteSettings(admin, { host: "ithub.mercer.local", tls: "internal" });
    await finishSetup(admin, {});
    await turnOn();
    invalidateSiteSettings();
    expect(await appUrls()).toEqual(["https://ithub.mercer.local", "https://ithub.mercer.example"]);
    expect(await linkUrl()).toBe("https://ithub.mercer.example");
    expect(await baseUrlFor(new Headers({ host: "ithub.mercer.local" }))).toBe("https://ithub.mercer.local");
    expect(await baseUrlFor(new Headers({ "x-forwarded-host": "ithub.mercer.example" }))).toBe(
      "https://ithub.mercer.example",
    );
    const post = (origin: string) => new Request("https://ithub.mercer.local/api/v1/x", { headers: { origin } });
    await expect(assertSameOrigin(post("https://ithub.mercer.example"))).resolves.toBeUndefined();
    await expect(assertSameOrigin(post("https://ithub.mercer.local"))).resolves.toBeUndefined();
    await expect(assertSameOrigin(post("https://evil.example.com"))).rejects.toBeInstanceOf(ForbiddenError);

    // Links can stay on the office address; with the tunnel off, only that address is left.
    await turnOn({ token: "", linksUseInternet: false });
    invalidateSiteSettings();
    expect(await linkUrl()).toBe("https://ithub.mercer.local");
    await setTunnelEnabled(admin, false);
    invalidateSiteSettings();
    expect(await appUrls()).toEqual(["https://ithub.mercer.local"]);
  });

  it("takes over Microsoft sign-in once a visit has come through it (owner, 2026-12-03)", async () => {
    process.env.ENTRA_TENANT_ID = "11111111-2222-4333-8444-555555555555";
    process.env.ENTRA_CLIENT_ID = "22222222-3333-4444-8555-666666666666";
    resetConfigForTests();
    invalidateEntraSettings();
    await saveSiteSettings(admin, { host: "ithub.mercer.local", tls: "none" });
    await finishSetup(admin, {});
    const officeUrl = (await loadSiteSettings()).url!;
    expect(officeUrl).toMatch(/^http:\/\/ithub\.mercer\.local/);
    const office = new Headers({ host: "ithub.mercer.local", "x-forwarded-proto": "http" });
    const internet = new Headers({ "x-forwarded-host": "ithub.mercer.example", "x-forwarded-proto": "https" });
    const callback = "https://ithub.mercer.example/api/auth/callback/entra";

    // Turned on, but nothing has come through the tunnel yet: still the office address, and the
    // Admin sees the redirect URI Microsoft will need.
    await turnOn();
    invalidateSiteSettings();
    let site = await loadSiteSettings();
    expect(site.microsoftUrl).toBe(officeUrl);
    expect(microsoftSignInElsewhere(site, office)).toBeUndefined();
    expect(await getTunnelSetup()).toMatchObject({ microsoftAtInternet: false, entraRedirectUri: callback });
    expect(await getEntraSetup(office)).toMatchObject({
      redirectUri: callback,
      addressOk: true, // the office address is plain http, but the internet address is HTTPS
      signInUrl: `${officeUrl}/sign-in`,
      officeRedirectUri: undefined, // Microsoft wouldn't take http://
    });

    // The first visit through it: Microsoft sign-in moves there, at once.
    await noteTunnelVisit(viaTunnel({ email: "riley@ithub.test" }));
    site = await loadSiteSettings();
    expect(site.microsoftUrl).toBe("https://ithub.mercer.example");
    expect(microsoftSignInElsewhere(site, office)).toBe("https://ithub.mercer.example");
    expect(microsoftSignInElsewhere(site, internet)).toBeUndefined();
    expect(await getTunnelSetup()).toMatchObject({ microsoftAtInternet: true });
    expect((await getEntraSetup(office)).signInUrl).toBe("https://ithub.mercer.example/sign-in");

    // Another internet address: back to the office until a visit comes through the new one.
    await turnOn({ token: "", host: "hub.mercer.example" });
    invalidateSiteSettings();
    expect((await loadSiteSettings()).microsoftUrl).toBe(officeUrl);

    // Off: the office address.
    await setTunnelEnabled(admin, false);
    invalidateSiteSettings();
    site = await loadSiteSettings();
    expect(site.microsoftUrl).toBe(officeUrl);
    expect(microsoftSignInElsewhere(site, office)).toBeUndefined();
  });

  it("is where the mailbox sign-in happens while remote access is on (owner, 2026-12-03)", async () => {
    await saveSiteSettings(admin, { host: "ithub.mercer.local", tls: "none" });
    await finishSetup(admin, {});
    const officeUrl = (await loadSiteSettings()).url!;
    const office = new Headers({ host: "ithub.mercer.local", "x-forwarded-proto": "http" });
    const internet = new Headers({ "x-forwarded-host": "ithub.mercer.example", "x-forwarded-proto": "https" });

    // Without it: the address from Admin → Address and HTTPS, whatever address the page is open at.
    expect(await getEmailSetup(office)).toMatchObject({
      signinRedirectUri: `${officeUrl}/api/email/connect/callback`,
      signinElsewhere: undefined,
    });
    expect(await getEmailSetup(new Headers({ host: "10.20.0.5" }))).toMatchObject({
      signinRedirectUri: `${officeUrl}/api/email/connect/callback`,
      signinElsewhere: officeUrl,
    });

    // On (before anything has come through it too): the internet address, and from the office the
    // sign-in continues there.
    await turnOn();
    invalidateSiteSettings();
    const callback = "https://ithub.mercer.example/api/email/connect/callback";
    expect(await getEmailSetup(office)).toMatchObject({
      signinRedirectUri: callback,
      signinElsewhere: "https://ithub.mercer.example",
    });
    expect(await getEmailSetup(internet)).toMatchObject({ signinRedirectUri: callback, signinElsewhere: undefined });

    // Off: the office address again.
    await setTunnelEnabled(admin, false);
    invalidateSiteSettings();
    expect(await getEmailSetup(office)).toMatchObject({
      signinRedirectUri: `${officeUrl}/api/email/connect/callback`,
      signinElsewhere: undefined,
    });
  });

  it("keeps the office address's redirect URI too when Microsoft accepts it", async () => {
    await saveSiteSettings(admin, { host: "ithub.mercer.local", tls: "internal" });
    await finishSetup(admin, {});
    await turnOn();
    invalidateSiteSettings();
    expect(await getEntraSetup(new Headers({ host: "ithub.mercer.local" }))).toMatchObject({
      redirectUri: "https://ithub.mercer.example/api/auth/callback/entra",
      officeRedirectUri: "https://ithub.mercer.local/api/auth/callback/entra",
    });
  });

  it("can be the same name as inside the office", async () => {
    await saveSiteSettings(admin, { host: "ithub.mercer.example", tls: "internal" });
    await finishSetup(admin, {});
    await turnOn();
    invalidateSiteSettings();
    expect(await appUrls()).toEqual(["https://ithub.mercer.example"]);
    expect((await getTunnelSetup()).entraRedirectUri).toBeUndefined();
  });
});
