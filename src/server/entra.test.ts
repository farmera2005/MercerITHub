import { describe, expect, it } from "vitest";
import type { Config } from "./config";
import { checkEntraDiscovery, describeFetchError, entraDiscoveryUrl } from "./entra";

const TENANT = "11111111-2222-4333-8444-555555555555";
// ENTRA_CLIENT_SECRET in the environment stands in for the secret file.
process.env.ENTRA_CLIENT_SECRET_FILE = "/nonexistent";
process.env.ENTRA_CLIENT_SECRET = "s3cret";

const cfg = (over: Partial<Config> = {}) => ({ ENTRA_TENANT_ID: TENANT, ENTRA_CLIENT_ID: "client", ...over }) as Config;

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
    expect(entraDiscoveryUrl(cfg())).toBe(
      `https://login.microsoftonline.com/${TENANT}/v2.0/.well-known/openid-configuration`,
    );
    expect(entraDiscoveryUrl(cfg({ OIDC_DISCOVERY_URL: "http://oidc.localhost:4400/x" }))).toBe(
      "http://oidc.localhost:4400/x",
    );
  });

  it("is fine when Microsoft sign-in isn't set up", async () => {
    const r = await checkEntraDiscovery(cfg({ ENTRA_CLIENT_ID: undefined }), failWith("ENOTFOUND"));
    expect(r).toEqual({ status: "ok", detail: "not set up (break-glass only)" });
  });

  it("is ok when the metadata has the sign-in endpoints", async () => {
    expect(await checkEntraDiscovery(cfg(), answer(metadata))).toEqual({ status: "ok" });
  });

  it("explains each way it can fail", async () => {
    const host = "login.microsoftonline.com";
    expect((await checkEntraDiscovery(cfg(), failWith("SELF_SIGNED_CERT_IN_CHAIN"))).detail).toMatch(
      new RegExp(`^${host}: the certificate isn't trusted .*firewall's CA certificate`),
    );
    expect((await checkEntraDiscovery(cfg(), failWith("ENOTFOUND"))).detail).toMatch(/doesn't resolve.*DNS/);
    expect((await checkEntraDiscovery(cfg(), failWith("ECONNREFUSED"))).detail).toMatch(/can't connect.*outbound/);
    expect((await checkEntraDiscovery(cfg(), answer({ error: "invalid_tenant" }, 400))).detail).toBe(
      `${host} answered HTTP 400. Check ENTRA_TENANT_ID.`,
    );
    expect((await checkEntraDiscovery(cfg(), answer({ issuer: "x" }))).detail).toMatch(/without the sign-in endpoints/);
    expect((await checkEntraDiscovery(cfg(), failWith("ECONNREFUSED"))).status).toBe("down");
  });

  it("reports a timeout plainly", () => {
    expect(describeFetchError(new DOMException("timed out", "TimeoutError"))).toMatch(/no answer within 4 seconds/);
  });
});
