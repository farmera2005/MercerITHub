import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../tests/db";
import { systemActor } from "./actor";
import { resetConfigForTests } from "./config";
import { db } from "./db";
import { invalidateEntraSettings, loadEntraSettings } from "./entra";
import { mutate } from "./mutate";
import { clearSettingsCache, setSetting } from "./settings";
import { resolveSecret, setStoredSecret } from "./stored-secrets";

const actor = systemActor();
const TENANT = "11111111-2222-4333-8444-555555555555";
const CLIENT = "22222222-3333-4444-8555-666666666666";
const saved = { ...process.env };

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  process.env.ENTRA_CLIENT_SECRET_FILE = "/nonexistent";
  delete process.env.ENTRA_CLIENT_SECRET;
  delete process.env.ENTRA_TENANT_ID;
  delete process.env.ENTRA_CLIENT_ID;
  resetConfigForTests();
  clearSettingsCache();
  invalidateEntraSettings();
});

afterEach(() => {
  process.env = { ...saved };
  resetConfigForTests();
});

const store = (value: string) => mutate(actor, (tx) => setStoredSecret(tx, actor, "entra_client_secret", value));

describe("stored secrets", () => {
  it("are encrypted at rest and audited without the value", async () => {
    await store("the-client-secret");
    const row = await db.storedSecret.findUniqueOrThrow({ where: { name: "entra_client_secret" } });
    expect(row.valueEncrypted).toMatch(/^v1\./);
    expect(row.valueEncrypted).not.toContain("the-client-secret");
    expect(await resolveSecret("entra_client_secret")).toEqual({ value: "the-client-secret", source: "app" });

    const events = await db.auditEvent.findMany();
    expect(events.map((e) => e.action)).toEqual(["secret.set"]);
    expect(JSON.stringify(events)).not.toContain("the-client-secret");
  });

  it("an empty value removes it", async () => {
    await store("x");
    await store("");
    expect(await resolveSecret("entra_client_secret")).toEqual({ source: "none" });
    expect((await db.auditEvent.findMany({ orderBy: { createdAt: "asc" } })).map((e) => e.action)).toEqual([
      "secret.set",
      "secret.clear",
    ]);
  });

  it("the installer's secret (file or variable) wins over the stored one", async () => {
    await store("from-the-app");
    process.env.ENTRA_CLIENT_SECRET = "from-the-server";
    expect(await resolveSecret("entra_client_secret")).toEqual({ value: "from-the-server", source: "server" });
  });
});

describe("effective Microsoft sign-in settings", () => {
  it("start empty, then come from the setup wizard", async () => {
    expect(await loadEntraSettings()).toMatchObject({
      tenantId: undefined,
      source: { tenantId: "none", clientId: "none", clientSecret: "none" },
    });
    await setSetting(actor, "entra.tenantId", TENANT);
    await setSetting(actor, "entra.clientId", CLIENT);
    await store("s3cret");
    invalidateEntraSettings();
    expect(await loadEntraSettings()).toEqual({
      tenantId: TENANT,
      clientId: CLIENT,
      clientSecret: "s3cret",
      source: { tenantId: "app", clientId: "app", clientSecret: "app" },
    });
  });

  it("use the installer's values where it set them", async () => {
    await setSetting(actor, "entra.tenantId", TENANT);
    process.env.ENTRA_CLIENT_ID = "33333333-4444-4555-8666-777777777777";
    resetConfigForTests();
    const s = await loadEntraSettings();
    expect(s.tenantId).toBe(TENANT);
    expect(s.clientId).toBe("33333333-4444-4555-8666-777777777777");
    expect(s.source).toMatchObject({ tenantId: "app", clientId: "server" });
  });
});
