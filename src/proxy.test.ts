import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";
import { proxy } from "./proxy";

const env = process.env as Record<string, string | undefined>;
const saved = env.NODE_ENV;
afterEach(() => {
  env.NODE_ENV = saved;
});

function csp(url: string, forwardedProto?: string): string {
  env.NODE_ENV = "production";
  const headers = forwardedProto ? { "x-forwarded-proto": forwardedProto } : undefined;
  return proxy(new NextRequest(url, { headers })).headers.get("content-security-policy") ?? "";
}

describe("Content-Security-Policy", () => {
  it("over plain HTTP by IP address (a new install), doesn't send the browser to https://", () => {
    // upgrade-insecure-requests here made browsers fetch every script and stylesheet over
    // https://<ip>/, where nothing answers yet: an unstyled page and "connection refused".
    expect(csp("http://10.10.20.15/welcome", "http")).not.toContain("upgrade-insecure-requests");
    expect(csp("http://web:3000/welcome", "http")).not.toContain("upgrade-insecure-requests");
    expect(csp("http://10.10.20.15/welcome")).not.toContain("upgrade-insecure-requests");
  });

  it("over HTTPS, upgrades any stray http:// request", () => {
    expect(csp("http://web:3000/", "https")).toContain("upgrade-insecure-requests");
    expect(csp("https://ithub.example.com/")).toContain("upgrade-insecure-requests");
  });

  it("always has a per-request script nonce", () => {
    expect(csp("http://10.10.20.15/", "http")).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  });
});

describe("the Teams tab (/teams)", () => {
  const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);
  afterEach(() => {
    delete env.TEAMS_CLOUD_URL;
  });

  it("only its pages may be framed, by Teams; everything else stays 'self'", () => {
    expect(csp("https://ithub.example.com/teams/tickets")).toContain(
      "frame-ancestors 'self' https://teams.microsoft.com https://*.teams.microsoft.com",
    );
    expect(csp("https://ithub.example.com/teams")).toContain("https://teams.cloud.microsoft");
    expect(csp("https://ithub.example.com/portal")).toContain("frame-ancestors 'self';");
    expect(csp("https://ithub.example.com/teamsfoo")).toContain("frame-ancestors 'self';");
  });

  it("the Teams stand-in may frame it only when IT Hub is pointed at it", () => {
    expect(csp("http://localhost:3000/teams/tab")).not.toContain("localhost:4900");
    env.TEAMS_CLOUD_URL = "http://localhost:4900";
    expect(csp("http://localhost:3000/teams/tab")).toContain("http://localhost:4900");
    expect(csp("http://localhost:3000/portal")).not.toContain("localhost:4900");
  });

  it("marks its requests as the tab's, and nobody else can", () => {
    const tab = proxy(new NextRequest("https://ithub.example.com/teams/tickets?x=1"));
    expect(forwarded(tab, "x-ith-surface")).toBe("teams");
    expect(forwarded(tab, "x-ith-path")).toBe("/teams/tickets?x=1");
    const forged = proxy(
      new NextRequest("https://ithub.example.com/portal", {
        headers: { "x-ith-surface": "teams", "x-ith-path": "/teams" },
      }),
    );
    expect(forwarded(forged, "x-ith-surface")).toBeNull();
    expect(forged.headers.get("x-middleware-override-headers")).not.toContain("x-ith-surface");
  });
});
