import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { testActor } from "../../../tests/actors";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { BadRequestError } from "@/server/errors";
import { clearSettingsCache } from "@/server/settings";
import { appUrl, invalidateSiteSettings, plannedUrl } from "@/server/site";
import { finishSetup } from "./setup";
import { getSiteSetup, saveSiteSettings, writeCaddyConfig } from "./site-setup";

const saved = { ...process.env };
let dir: string;

/** A throwaway self-signed certificate (and its key) for `host`. */
function selfSigned(host: string): { cert: string; key: string } {
  const d = mkdtempSync(join(tmpdir(), "ithub-cert-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-subj",
      `/CN=${host}`,
      "-addext",
      `subjectAltName=DNS:${host}`,
      "-keyout",
      join(d, "k.pem"),
      "-out",
      join(d, "c.pem"),
    ],
    { stdio: "ignore" },
  );
  return { cert: readFileSync(join(d, "c.pem"), "utf8"), key: readFileSync(join(d, "k.pem"), "utf8") };
}

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  dir = mkdtempSync(join(tmpdir(), "ithub-caddy-"));
  delete process.env.APP_URL;
  (process.env as Record<string, string>).NODE_ENV = "production"; // no localhost default address
  process.env.CADDY_CONFIG_DIR = dir;
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  resetConfigForTests();
  clearSettingsCache();
  invalidateSiteSettings();
});

afterEach(() => {
  process.env = { ...saved };
  resetConfigForTests();
});

const admin = testActor(["ADMIN"]);
const caddyfile = () => readFileSync(join(dir, "Caddyfile"), "utf8");

describe("Address and HTTPS", () => {
  it("has no address on a fresh install, so any address works", async () => {
    expect(await appUrl()).toBeUndefined();
    expect((await writeCaddyConfig()).written).toBe(true);
    expect(caddyfile()).toMatch(/^:80 \{\n\timport app/m);
  });

  it("an address is only planned during setup, and enforced once the wizard is finished", async () => {
    await saveSiteSettings(admin, { host: "ithub.example.com", tls: "none" });
    expect(await plannedUrl()).toBe("http://ithub.example.com");
    expect(await appUrl()).toBeUndefined(); // any address still works, so nobody is locked out
    await finishSetup(admin, {});
    invalidateSiteSettings();
    expect(await appUrl()).toBe("http://ithub.example.com");
  });

  it("your own certificate: checked against its key and the address before it's used", async () => {
    const good = selfSigned("ithub.example.com");
    const other = selfSigned("other.example.com");
    await expect(
      saveSiteSettings(admin, {
        host: "ithub.example.com",
        tls: "custom",
        certificate: good.cert,
        privateKey: other.key,
      }),
    ).rejects.toThrow(/key doesn't belong/);
    await expect(
      saveSiteSettings(admin, {
        host: "ithub.example.com",
        tls: "custom",
        certificate: other.cert,
        privateKey: other.key,
      }),
    ).rejects.toThrow(/isn't for ithub\.example\.com/);
    await expect(
      saveSiteSettings(admin, { host: "ithub.example.com", tls: "custom", certificate: "nope", privateKey: good.key }),
    ).rejects.toBeInstanceOf(BadRequestError);

    await saveSiteSettings(admin, {
      host: "ithub.example.com",
      tls: "custom",
      certificate: good.cert,
      privateKey: good.key,
    });
    const view = await getSiteSetup();
    expect(view).toMatchObject({ url: "https://ithub.example.com", tls: "custom", hasCertificate: true });
    expect(readFileSync(join(dir, "cert.pem"), "utf8")).toBe(good.cert);
    expect(statSync(join(dir, "key.pem")).mode & 0o077).toBe(0); // the key: owner only
    expect(caddyfile()).toContain("tls /etc/caddy/live/cert.pem /etc/caddy/live/key.pem");
    expect(caddyfile()).not.toContain("PRIVATE KEY"); // the key stays in its own file
    // Stored encrypted, and never in the audit log.
    const row = await db.storedSecret.findUniqueOrThrow({ where: { name: "tls_key" } });
    expect(row.valueEncrypted).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain("PRIVATE KEY");
  });

  it("plain HTTP by IP keeps working until setup is finished, then redirects to the address", async () => {
    await saveSiteSettings(admin, { host: "ithub.example.com", tls: "internal" });
    expect(caddyfile()).not.toContain("redir https://");
    await finishSetup(admin, {});
    await writeCaddyConfig();
    expect(caddyfile()).toContain("redir https://ithub.example.com{uri} permanent");
  });

  it("refuses HTTPS without an address, and APP_URL in .env takes over", async () => {
    await expect(saveSiteSettings(admin, { host: "", tls: "internal" })).rejects.toThrow(/needs the address/);
    process.env.APP_URL = "https://hub.internal";
    resetConfigForTests();
    invalidateSiteSettings();
    expect(await appUrl()).toBe("https://hub.internal");
    expect((await getSiteSetup()).onServer).toBe(true);
    await expect(saveSiteSettings(admin, { host: "x.example.com", tls: "none" })).rejects.toThrow(/APP_URL/);
  });
});
