import { describe, expect, it, vi } from "vitest";
import { defaultServiceUrl, teamsCloud } from "./cloud";
import { BotTokenError, botTokenProvider, explainTokenError, requestBotToken } from "./token";

const creds = {
  tenantId: "11111111-2222-4333-8444-555555555555",
  appId: "b0b0b0b0-0000-4000-8000-000000000001",
  secret: "s3cret",
  loginEndpoint: "https://login.example.test/",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("explainTokenError", () => {
  const err = (code: string) => ({ error: "x", error_description: `AADSTS${code}: something. Trace ID: abc` });
  it.each([
    ["7000215", /client secret is wrong/],
    ["7000222", /expired/],
    ["700016", /doesn't know this app ID/],
    ["90002", /doesn't know your tenant/],
    ["90023", /doesn't know your tenant/],
  ])("explains AADSTS%s", (code, re) => {
    expect(explainTokenError(400, err(code))).toMatch(re);
  });

  it("names the status and code when it doesn't know them", () => {
    expect(explainTokenError(400, err("50126"))).toBe("Microsoft refused the bot's sign-in (HTTP 400, AADSTS50126).");
    expect(explainTokenError(502, null)).toBe("Microsoft refused the bot's sign-in (HTTP 502).");
  });
});

describe("requestBotToken", () => {
  it("asks the tenant's token endpoint with client credentials", async () => {
    const fetchFn = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      json(200, { access_token: "tok", expires_in: "3599", token_type: "Bearer" }),
    );
    const before = Date.now();
    const t = await requestBotToken(creds, "https://api.botframework.com/.default", fetchFn as typeof fetch);
    expect(t.token).toBe("tok");
    expect(t.expiresAt).toBeGreaterThanOrEqual(before + 3_599_000);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toBe(`https://login.example.test/${creds.tenantId}/oauth2/v2.0/token`);
    const form = new URLSearchParams(String(init?.body));
    expect(Object.fromEntries(form)).toEqual({
      client_id: creds.appId,
      client_secret: "s3cret",
      scope: "https://api.botframework.com/.default",
      grant_type: "client_credentials",
    });
  });

  it("explains a refusal", async () => {
    const fetchFn = (async () =>
      json(401, {
        error: "invalid_client",
        error_description: "AADSTS7000215: Invalid client secret provided.",
      })) as typeof fetch;
    const err = await requestBotToken(creds, "s", fetchFn).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BotTokenError);
    expect((err as BotTokenError).status).toBe(401);
    expect((err as BotTokenError).message).toMatch(/client secret is wrong/);
  });

  it("says when Microsoft can't be reached, or answers without a token", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(requestBotToken(creds, "s", down)).rejects.toThrow(
      "Couldn't reach login.example.test to sign the bot in.",
    );
    const odd = (async () => json(200, { nope: true })) as typeof fetch;
    await expect(requestBotToken(creds, "s", odd)).rejects.toThrow("Microsoft's answer had no token in it.");
  });
});

describe("botTokenProvider", () => {
  it("keeps each scope's token until five minutes before it expires", async () => {
    let n = 0;
    let expiresIn = 3600;
    const fetchFn = vi.fn(async () => json(200, { access_token: `t${++n}`, expires_in: expiresIn }));
    const token = botTokenProvider(creds, fetchFn as unknown as typeof fetch);
    expect(await token("a")).toBe("t1");
    expect(await token("a")).toBe("t1");
    expect(await token(["b", "c"])).toBe("t2");
    expect(await token("b c")).toBe("t2");
    expiresIn = 200; // under five minutes: never reused
    expect(await token("d")).toBe("t3");
    expect(await token("d")).toBe("t4");
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });
});

describe("teamsCloud", () => {
  it("is Microsoft's public cloud unless the stand-in is set", () => {
    const c = teamsCloud(undefined);
    expect(c.loginEndpoint).toBe("https://login.microsoftonline.com");
    expect(c.botScope).toBe("https://api.botframework.com/.default");
    expect(defaultServiceUrl(undefined)).toBe("https://smba.trafficmanager.net/teams/");
  });

  it("points the Bot Framework at the stand-in, with an issuer outside its login address", () => {
    const c = teamsCloud("http://localhost:4900/");
    expect(c.loginEndpoint).toBe("http://localhost:4900/login");
    expect(c.tokenIssuer).toBe("http://localhost:4900/botframework");
    expect(c.tokenIssuer.startsWith(c.loginEndpoint)).toBe(false);
    expect(c.openIdMetadataUrl).toBe("http://localhost:4900/botframework/v1/.well-known/openidconfiguration");
    expect(c.botScope).toBe("https://api.botframework.com/.default");
    expect(defaultServiceUrl("http://localhost:4900")).toBe("http://localhost:4900/teams/");
  });
});
