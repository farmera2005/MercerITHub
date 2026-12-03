import { expect, test } from "@playwright/test";
import { CF_ACCESS_PORT, E2E_BASE_URL } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Admin → Remote access (Cloudflare Tunnel behind Cloudflare Access, decision 44). An Admin pastes
 * what the Cloudflare dashboard shows; then requests through the tunnel (as Caddy's forward_auth
 * asks about them) need a valid Access token. Tokens come from the Access stand-in. No connector
 * runs here (that's the Docker install), so the page says so.
 */
const CF = `http://localhost:${CF_ACCESS_PORT}`;
const HOST = "ithub.mercer.example";
const AUD = "c3".repeat(32);
const TOKEN = Buffer.from(
  JSON.stringify({
    a: "0123456789abcdef0123456789abcdef",
    t: "11111111-2222-4333-8444-555555555555",
    s: "c2VjcmV0LXNlY3JldC1zZWNyZXQ=",
  }),
).toString("base64");

const accessToken = async () =>
  (
    (await (
      await fetch(`${CF}/_test/token`, {
        method: "POST",
        body: JSON.stringify({ team: "mercer.cloudflareaccess.com", aud: AUD, email: "riley@ithub.test" }),
      })
    ).json()) as { token: string }
  ).token;

/** What Caddy's forward_auth sends for a request that came through the tunnel. */
const throughTunnel = (token?: string) =>
  fetch(`${E2E_BASE_URL}/api/tunnel/check`, {
    headers: {
      "x-forwarded-host": HOST,
      "x-forwarded-uri": "/tickets",
      ...(token ? { "cf-access-jwt-assertion": token } : {}),
    },
  });

test.afterAll(async () => {
  // Leave the other tests one address again.
  await query("update settings set value = 'false'::jsonb where key = 'tunnel.enabled'");
});

test("an Admin sets up remote access, and only requests with a Cloudflare Access sign-in get through", async ({
  page,
}) => {
  await signInAs(page, "admin@ithub.test");
  await expectSignedIn(page, "Ada Admin");
  await page.goto("/admin/remote-access");
  await expect(page.getByRole("heading", { name: "Remote access" })).toBeVisible();
  const steps = page.getByTestId("tunnel-steps");
  await expect(steps.getByTestId("copy-tunnel-service")).toHaveText("caddy:8080");

  // Before it's on, anything through the tunnel is refused.
  expect((await throughTunnel(await accessToken())).status).toBe(403);

  // Paste the install command (IT Hub finds the token in it), the hostname and the Access app.
  const form = page.getByRole("form", { name: "Remote access settings" });
  await form.getByLabel("Tunnel token").fill(`sudo cloudflared service install ${TOKEN}`);
  await form.getByLabel("Internet address (the public hostname)").fill(HOST);
  await expect(steps.getByTestId("copy-tunnel-hostname")).toHaveText(HOST);
  await form.getByLabel("Team domain").fill("mercer");
  await form.getByLabel("Application Audience (AUD) tag").fill(AUD);
  await form.getByRole("button", { name: "Save and turn on" }).click();
  await expect(page.getByTestId("tunnel-saved")).toContainText("Remote access is on");
  const status = page.getByTestId("tunnel-status");
  await expect(status).toContainText(`https://${HOST}`);
  await expect(page.getByTestId("tunnel-connector")).toHaveText("No connector here");
  await expect(page.getByTestId("tunnel-token-state")).toContainText("tunnel 11111111-2222-4333-8444-555555555555");
  // Microsoft sign-in is set up here: the internet address needs its redirect URI too.
  await expect(page.getByTestId("tunnel-entra-redirect")).toContainText(`https://${HOST}/api/auth/callback/entra`);
  expect(await query("select 1 from audit_events where entity_id = 'cloudflare_tunnel_token'")).toHaveLength(1);

  // Through the tunnel: let through with an Access token (within seconds of saving), refused without.
  const token = await accessToken();
  await expect.poll(async () => (await throughTunnel(token)).status, { timeout: 10_000 }).toBe(204);
  const refused = await throughTunnel();
  expect(refused.status).toBe(403);
  expect(await refused.text()).toContain("has no Cloudflare Access token");

  // The page shows the last visit and the last refusal, and checks Cloudflare Access's keys.
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("tunnel-last-visit")).toContainText("riley@ithub.test", { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await expect(page.getByTestId("tunnel-last-refusal")).toContainText("has no Cloudflare Access token");
  await status.getByRole("button", { name: "Check it" }).click();
  const checks = page.getByTestId("tunnel-checks");
  await expect(checks.locator("li", { hasText: "Cloudflare Access" })).toHaveAttribute("data-status", "ok");
  await expect(checks.locator("li", { hasText: "Visits" })).toHaveAttribute("data-status", "ok");
  await page.screenshot({ path: "test-results/remote-access-on.png", fullPage: true });

  // Off: the tunnel is refused again, and the token stays saved for next time.
  await status.getByRole("button", { name: "Turn off remote access" }).click();
  await expect(page.getByTestId("tunnel-status")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save and turn on" })).toBeVisible();
  await expect.poll(async () => (await throughTunnel(token)).status, { timeout: 10_000 }).toBe(403);
  expect(await (await throughTunnel(token)).text()).toContain("turned off");
});
