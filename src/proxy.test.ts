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
