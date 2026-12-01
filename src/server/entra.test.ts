import { describe, expect, it } from "vitest";
import type { Config } from "./config";
import { checkEntraDiscovery, describeFetchError, entraDiscoveryUrl, entraReady, type EntraSettings } from "./entra";

const TENANT = "11111111-2222-4333-8444-555555555555";
const cfg = (over: Partial<Config> = {}) => ({ ...over }) as Config;
const ready: EntraSettings = {
  tenantId: TENANT,
  clientId: "22222222-3333-4444-8555-666666666666",
  clientSecret: "s3cret",
  source: { tenantId: "app", clientId: "app", clientSecret: "app" },
};

const metadata = {
  authorization_endpoint: "https://login.example/authorize",
  token_endpoint: "https://login.example/token",
  jwks_uri: "https://login.example/keys",
};
const answer = (body: unknown, status = 200) => (async () => Response.json(body, { status })) as typeof fetch;
const failWith = (code: string) =>
  (async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) });
  }) as typeof fetch;

describe("Entra sign-in metadata", () => {
  it("uses the tenant's Microsoft URL unless a stand-in is configured", () => {
    expect(entraDiscoveryUrl(TENANT, cfg())).toBe(
      `https://login.microsoftonline.com/${TENANT}/v2.0/.well-known/openid-configuration`,
    );
    expect(entraDiscoveryUrl(TENANT, cfg({ OIDC_DISCOVERY_URL: "http://oidc.localhost:4400/x" }))).toBe(
      "http://oidc.localhost:4400/x",
    );
  });

  it("needs all three values before Microsoft sign-in is offered", () => {
    expect(entraReady(ready)).toBe(true);
    expect(entraReady({ ...ready, clientSecret: undefined })).toBe(false);
    expect(entraReady({ ...ready, tenantId: undefined })).toBe(false);
  });

  it("is fine when Microsoft sign-in isn't set up", async () => {
    const r = await checkEntraDiscovery({ ...ready, clientId: undefined }, failWith("ENOTFOUND"), cfg());
    expect(r).toEqual({ status: "ok", detail: "not set up (break-glass only)" });
  });

  it("is ok when the metadata has the sign-in endpoints", async () => {
    expect(await checkEntraDiscovery(ready, answer(metadata), cfg())).toEqual({ status: "ok" });
  });

  it("explains each way it can fail", async () => {
    const host = "login.microsoftonline.com";
    const check = (f: typeof fetch) => checkEntraDiscovery(ready, f, cfg());
    expect((await check(failWith("SELF_SIGNED_CERT_IN_CHAIN"))).detail).toMatch(
      new RegExp(`^${host}: the certificate isn't trusted .*Exempt login\\.microsoftonline\\.com`),
    );
    expect((await check(failWith("ENOTFOUND"))).detail).toMatch(/doesn't resolve.*DNS/);
    expect((await check(failWith("ECONNREFUSED"))).detail).toMatch(/can't connect.*outbound/);
    expect((await check(answer({ error: "invalid_tenant" }, 400))).detail).toBe(
      `${host} answered HTTP 400. Check the tenant ID.`,
    );
    expect((await check(answer({ issuer: "x" }))).detail).toMatch(/without the sign-in endpoints/);
    expect((await check(failWith("ECONNREFUSED"))).status).toBe("down");
  });

  it("reports a timeout plainly", () => {
    expect(describeFetchError(new DOMException("timed out", "TimeoutError"))).toMatch(/no answer within 4 seconds/);
  });
});
