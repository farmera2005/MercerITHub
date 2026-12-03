import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { testActor } from "../../../tests/actors";
import { assertSameOrigin } from "@/server/api";
import { breakGlassAllowedFor } from "@/server/breakglass-policy";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { BadRequestError, ForbiddenError } from "@/server/errors";
import { clearSettingsCache } from "@/server/settings";
import { appUrls, baseUrlFor, invalidateSiteSettings, linkUrl } from "@/server/site";
import { resetAccessCacheForTests } from "./cloudflare-access";
import { finishSetup } from "./setup";
import { saveSiteSettings } from "./site-setup";
import {
  checkTunnelRequest,
  getTunnelSetup,
  parseTunnelToken,
  resetTunnelMemoryForTests,
  saveTunnelSettings,
  setTunnelEnabled,
} from "./tunnel";

/** Remote access through a Cloudflare Tunnel, behind Cloudflare Access (decision 44). */
const CF_PORT = 4811;
const CF = `http://localhost:${CF_PORT}`;
const TEAM = "mercer.cloudflareaccess.com";
const AUD = "a1".repeat(32);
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
let standin: ChildProcess;
let tunnelDir: string;
let caddyDir: string;

beforeAll(async () => {
  standin = spawn(process.execPath, ["docker/dev/cloudflare/server.mjs"], {
    env: { ...process.env, CF_ACCESS_PORT: String(CF_PORT) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${CF}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 100));
  }
}, 30_000);
afterAll(() => standin?.kill());

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  tunnelDir = mkdtempSync(join(tmpdir(), "ithub-tunnel-"));
  caddyDir = mkdtempSync(join(tmpdir(), "ithub-caddy-"));
  delete process.env.APP_URL;
  (process.env as Record<string, string>).NODE_ENV = "production";
  process.env.TUNNEL_DIR = tunnelDir;
  process.env.CADDY_CONFIG_DIR = caddyDir;
  process.env.CLOUDFLARE_ACCESS_CERTS_URL = `${CF}/cdn-cgi/access/certs`;
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  resetConfigForTests();
  clearSettingsCache();
  invalidateSiteSettings();
  resetAccessCacheForTests();
  resetTunnelMemoryForTests();
});

afterEach(() => {
  process.env = { ...saved };
  resetConfigForTests();
});

const accessToken = async (body: Record<string, unknown> = {}) =>
  (
    (await (
      await fetch(`${CF}/_test/token`, { method: "POST", body: JSON.stringify({ team: TEAM, aud: AUD, ...body }) })
    ).json()) as { token: string }
  ).token;

const viaTunnel = (token?: string, host = "ithub.mercer.example") =>
  new Headers({ host, "x-forwarded-host": host, ...(token ? { "cf-access-jwt-assertion": token } : {}) });

async function turnOn(extra: Partial<Parameters<typeof saveTunnelSettings>[1]> = {}) {
  return saveTunnelSettings(admin, {
    host: "ithub.mercer.example",
    accessTeam: "mercer",
    accessAud: AUD,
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
  it("turning it on needs every value, and a real token", async () => {
    await expect(turnOn({ accessAud: "" })).rejects.toThrow(/Application Audience/);
    await expect(turnOn({ token: "" })).rejects.toThrow(/the tunnel token/);
    await expect(turnOn({ token: "not a token" })).rejects.toBeInstanceOf(BadRequestError);
    // Saving without turning it on doesn't need them all.
    await saveTunnelSettings(admin, { host: "ithub.mercer.example", accessTeam: "", accessAud: "", enabled: false });
    expect((await getTunnelSetup()).enabled).toBe(false);
  });

  it("hands the token to the connector and opens Caddy's tunnel listener; off undoes both", async () => {
    const view = await turnOn();
    expect(view).toMatchObject({
      enabled: true,
      accessTeam: TEAM, // "mercer" was expanded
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
    expect(readFileSync(join(caddyDir, "Caddyfile"), "utf8")).toContain("http://:8080 {");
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

describe("requests through the tunnel", () => {
  it("need a valid Cloudflare Access token for this application", async () => {
    await turnOn();
    expect(await checkTunnelRequest(viaTunnel(await accessToken({ email: "riley@ithub.test" })), "/")).toEqual({
      ok: true,
    });
    expect(await checkTunnelRequest(viaTunnel(), "/")).toMatchObject({
      ok: false,
      reason: /no Cloudflare Access token/,
    });
    expect(await checkTunnelRequest(viaTunnel(await accessToken({ aud: "b2".repeat(32) })))).toMatchObject({
      reason: /another Access application/,
    });
    expect(
      await checkTunnelRequest(viaTunnel(await accessToken({ team: "other.cloudflareaccess.com" }))),
    ).toMatchObject({ reason: /another Zero Trust team/ });
    expect(await checkTunnelRequest(viaTunnel(await accessToken({ expiresIn: -60 })))).toMatchObject({
      reason: /expired/,
    });
    expect(await checkTunnelRequest(viaTunnel(await accessToken({ otherKey: true })))).toMatchObject({
      reason: /isn't signed by this Zero Trust team/,
    });
    expect(await checkTunnelRequest(viaTunnel(await accessToken(), "evil.example.com"))).toMatchObject({
      reason: /IT Hub's internet address is ithub\.mercer\.example/,
    });
    // What Admin → Remote access shows (recorded at most once a minute).
    await new Promise((r) => setTimeout(r, 100));
    const view = await getTunnelSetup();
    expect(view.lastVisit?.email).toBe("riley@ithub.test");
    expect(view.lastRefusal?.reason).toMatch(/internet address is ithub\.mercer\.example/); // the latest
  });

  it("never get break-glass sign-in, whatever addresses it's allowed from", async () => {
    process.env.BREAKGLASS_ENABLED = "true";
    process.env.BREAKGLASS_ALLOWED_CIDRS = "0.0.0.0/0";
    resetConfigForTests();
    expect(await breakGlassAllowedFor(new Headers({ "x-forwarded-for": "10.1.1.1" }))).toBe(true);
    expect(
      await breakGlassAllowedFor(new Headers({ "x-forwarded-for": "203.0.113.9", "cf-connecting-ip": "203.0.113.9" })),
    ).toBe(false);
    expect(await breakGlassAllowedFor(new Headers({ "x-forwarded-for": "10.1.1.1", "cf-ray": "8f0c" }))).toBe(false);
  });

  it("are all refused while remote access is off or Access isn't set up", async () => {
    const token = await accessToken();
    expect(await checkTunnelRequest(viaTunnel(token))).toMatchObject({ reason: /turned off/ });
    await saveTunnelSettings(admin, { host: "ithub.mercer.example", accessTeam: "", accessAud: "", enabled: false });
    expect(await checkTunnelRequest(viaTunnel(token))).toMatchObject({ reason: /turned off/ });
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

  it("can be the same name as inside the office", async () => {
    await saveSiteSettings(admin, { host: "ithub.mercer.example", tls: "internal" });
    await finishSetup(admin, {});
    await turnOn();
    invalidateSiteSettings();
    expect(await appUrls()).toEqual(["https://ithub.mercer.example"]);
    expect((await getTunnelSetup()).entraRedirectUri).toBeUndefined();
  });
});
