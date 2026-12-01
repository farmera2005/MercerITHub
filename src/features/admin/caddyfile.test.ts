import { describe, expect, it } from "vitest";
import { renderCaddyfile } from "./caddyfile";

describe("Caddy config from Address and HTTPS", () => {
  it("serves plain HTTP on any name or IP until HTTPS is set up", () => {
    const out = renderCaddyfile({ host: "", tls: "none", redirectHttp: false });
    expect(out).toMatch(/^:80 \{\n\timport app\n\}/m);
    expect(out).not.toMatch(/^\S+\.\S+ \{/m); // no named HTTPS site
    expect(renderCaddyfile({ host: "ithub.example.com", tls: "none", redirectHttp: true })).toMatch(
      /^:80 \{\n\timport app/m,
    );
  });

  it("Let's Encrypt via Cloudflare reads the token from its file", () => {
    const out = renderCaddyfile({
      host: "ithub.example.com",
      tls: "cloudflare",
      acmeEmail: "it@example.com",
      redirectHttp: false,
    });
    expect(out).toContain(
      "ithub.example.com {\n\ttls it@example.com {\n\t\tdns cloudflare {file./etc/caddy/live/cloudflare_api_token}",
    );
    expect(out).not.toMatch(/dns cloudflare [A-Za-z0-9_-]{30,}/); // never the token itself
  });

  it("uses your own certificate files", () => {
    const out = renderCaddyfile({ host: "ithub.example.com", tls: "custom", redirectHttp: false });
    expect(out).toContain("\ttls /etc/caddy/live/cert.pem /etc/caddy/live/key.pem");
  });

  it("with Caddy's own CA, serves its root certificate, also over plain HTTP", () => {
    const out = renderCaddyfile({ host: "ithub.example.com", tls: "internal", redirectHttp: false });
    expect(out).toContain("\ttls internal");
    expect(out.match(/handle \/ithub-root-ca\.crt/g)).toHaveLength(2);
  });

  it("keeps plain HTTP by IP working during setup, then redirects it to the address", () => {
    const during = renderCaddyfile({ host: "ithub.example.com", tls: "internal", redirectHttp: false });
    expect(during).toMatch(/:80 \{[\s\S]*import app\n\}/);
    const after = renderCaddyfile({ host: "ithub.example.com", tls: "internal", redirectHttp: true });
    expect(after).toContain("redir https://ithub.example.com{uri} permanent");
  });
});

describe("docker/caddy/Caddyfile", () => {
  it("is what the app writes for a fresh install (compose-init.sh seeds Caddy's config with it)", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("docker/caddy/Caddyfile", "utf8")).toBe(
      renderCaddyfile({ host: "", tls: "none", redirectHttp: false }),
    );
  });
});
