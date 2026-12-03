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

describe("Cloudflare Tunnel (decision 44)", () => {
  it("adds the tunnel listener only while remote access is on, for the internet address only", () => {
    const off = renderCaddyfile({ host: "ithub.example.com", tls: "internal", redirectHttp: true });
    expect(off).not.toContain("http://:8080 {");
    for (const on of [
      renderCaddyfile({
        host: "ithub.example.com",
        tls: "internal",
        redirectHttp: true,
        tunnelHost: "hub.example.net",
      }),
      renderCaddyfile({ host: "", tls: "none", redirectHttp: false, tunnelHost: "hub.example.net" }),
    ]) {
      const block = on.slice(on.indexOf("http://:8080 {"));
      expect(block).toContain("@otherHost not host hub.example.net");
      expect(block).toMatch(/respond @otherHost ".*hub\.example\.net.*" 421/);
      // The visitor's own address and https, whatever the request claimed.
      expect(block).toContain("header_up X-Forwarded-For {http.request.header.Cf-Connecting-Ip}");
      expect(block).toContain("header_up X-Forwarded-Proto https");
      expect(block).not.toContain("import app"); // the app snippet refuses Cloudflare traffic
    }
  });

  it("refuses Cloudflare traffic on the normal listeners", () => {
    const out = renderCaddyfile({ host: "ithub.example.com", tls: "internal", redirectHttp: false });
    const app = out.slice(out.indexOf("(app) {"), out.indexOf("reverse_proxy"));
    expect(app).toMatch(/@cloudflare expression \{header\.Cf-Ray\} != "" \|\| \{header\.Cf-Connecting-Ip\} != ""/);
    expect(app).toMatch(/respond @cloudflare ".*http:\/\/caddy:8080.*" 421/);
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
