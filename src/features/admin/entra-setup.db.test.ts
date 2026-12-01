import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { systemActor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { invalidateEntraSettings } from "@/server/entra";
import { clearSettingsCache } from "@/server/settings";
import { checkEntraSetup, getEntraSetup, saveEntraSettings } from "./entra-setup";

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
  for (const k of [
    "ENTRA_CLIENT_SECRET",
    "ENTRA_TENANT_ID",
    "ENTRA_CLIENT_ID",
    "OIDC_DISCOVERY_URL",
    "ENTRA_GRAPH_DISABLED",
  ])
    delete process.env[k];
  resetConfigForTests();
  clearSettingsCache();
  invalidateEntraSettings();
});

afterEach(() => {
  process.env = { ...saved };
  resetConfigForTests();
});

/** A fake Microsoft: discovery, the token endpoint and two Graph reads, each overridable. */
function microsoft(over: { token?: Response; users?: number; groups?: number } = {}): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/.well-known/openid-configuration"))
      return Response.json({
        authorization_endpoint: "https://login.microsoftonline.com/t/oauth2/v2.0/authorize",
        token_endpoint: "https://login.microsoftonline.com/t/oauth2/v2.0/token",
        jwks_uri: "https://login.microsoftonline.com/t/discovery/v2.0/keys",
      });
    if (url.endsWith("/token")) return over.token ?? Response.json({ access_token: "tok", expires_in: 3600 });
    if (url.includes("/users")) return Response.json({ value: [] }, { status: over.users ?? 200 });
    if (url.includes("/groups")) return Response.json({ value: [] }, { status: over.groups ?? 200 });
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
}

const enter = () => saveEntraSettings(actor, { tenantId: TENANT, clientId: CLIENT, clientSecret: "the-secret" });

describe("Microsoft sign-in in the setup wizard", () => {
  it("saves the IDs and the encrypted secret together, audited without the secret", async () => {
    const view = await enter();
    expect(view).toMatchObject({ tenantId: TENANT, clientId: CLIENT, hasSecret: true, ready: true });
    expect(view.source).toEqual({ tenantId: "app", clientId: "app", clientSecret: "app" });
    const events = await db.auditEvent.findMany({ orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.action).sort()).toEqual(["secret.set", "setting.update", "setting.update"]);
    expect(JSON.stringify(events)).not.toContain("the-secret");
  });

  it("an empty secret keeps the stored one; nothing changed means nothing audited", async () => {
    await enter();
    await saveEntraSettings(actor, { tenantId: TENANT, clientId: CLIENT, clientSecret: "" });
    expect((await getEntraSetup()).hasSecret).toBe(true);
    expect(await db.auditEvent.count()).toBe(3);
  });

  it("leaves values the installer set alone", async () => {
    process.env.ENTRA_TENANT_ID = "99999999-2222-4333-8444-555555555555";
    resetConfigForTests();
    await enter();
    const view = await getEntraSetup();
    expect(view.tenantId).toBe("99999999-2222-4333-8444-555555555555");
    expect(view.source.tenantId).toBe("server");
    expect(await db.setting.findUnique({ where: { key: "entra.tenantId" } })).toBeNull();
  });

  it("checks every piece and passes when Microsoft accepts them", async () => {
    await enter();
    const items = await checkEntraSetup(microsoft());
    expect(items.map((i) => [i.name, i.status])).toEqual([
      ["Reach Microsoft (sign-in metadata)", "ok"],
      ["Client ID and secret", "ok"],
      ["Directory sync permissions (Graph)", "ok"],
    ]);
  });

  it("explains a wrong secret", async () => {
    await enter();
    const token = Response.json(
      { error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret provided.\r\nTrace ID: x" },
      { status: 401 },
    );
    const items = await checkEntraSetup(microsoft({ token }));
    expect(items.at(-1)).toMatchObject({ name: "Client ID and secret", status: "failed" });
    expect(items.at(-1)!.detail).toMatch(/client secret is wrong.*Value.*AADSTS7000215/);
  });

  it("explains missing admin consent for the directory sync", async () => {
    await enter();
    const items = await checkEntraSetup(microsoft({ groups: 403 }));
    expect(items.at(-1)).toMatchObject({ status: "failed" });
    expect(items.at(-1)!.detail).toMatch(/Missing admin consent for GroupMember\.Read\.All/);
  });

  it("asks for the details first when they're missing", async () => {
    const items = await checkEntraSetup(microsoft());
    expect(items).toEqual([
      expect.objectContaining({ status: "failed", detail: expect.stringMatching(/Enter the tenant ID/) }),
    ]);
  });
});
