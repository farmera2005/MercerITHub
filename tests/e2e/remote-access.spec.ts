import { expect, test } from "@playwright/test";
import { E2E_BASE_URL } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Admin → Remote access (Cloudflare Tunnel, decision 44). An Admin pastes the install command the
 * Cloudflare dashboard shows and the internet address; the page walks through the Cloudflare side
 * with the values to enter, and shows whether visits through the tunnel came signed in with
 * Cloudflare Access. No connector runs here (that's the Docker install), so the page says so.
 */
const HOST = "ithub.mercer.example";
const TOKEN = Buffer.from(
  JSON.stringify({
    a: "0123456789abcdef0123456789abcdef",
    t: "11111111-2222-4333-8444-555555555555",
    s: "c2VjcmV0LXNlY3JldC1zZWNyZXQ=",
  }),
).toString("base64");

/** A page request as Caddy's tunnel listener passes it on. */
const throughTunnel = (path: string, email?: string) =>
  fetch(`${E2E_BASE_URL}${path}`, {
    headers: {
      "x-forwarded-for": "127.0.0.1", // an address break-glass is allowed from here
      "cf-connecting-ip": "127.0.0.1",
      "cf-ray": "8f0c1a2b3c4d5e6f-LHR",
      ...(email
        ? { "cf-access-jwt-assertion": "eyJhbGciOiJSUzI1NiJ9.e30.c2ln", "cf-access-authenticated-user-email": email }
        : {}),
    },
  });

test.afterAll(async () => {
  // Leave the other tests one address again.
  await query("update settings set value = 'false'::jsonb where key = 'tunnel.enabled'");
});

test("an Admin sets up remote access, and the page shows whether visits came through Cloudflare Access", async ({
  page,
}) => {
  await signInAs(page, "admin@ithub.test");
  await expectSignedIn(page, "Ada Admin");
  await page.goto("/admin/remote-access");
  await expect(page.getByRole("heading", { name: "Remote access" })).toBeVisible();
  // Cloudflare's menus as they are now; nothing asks for a team domain or AUD tag.
  await expect(page.getByTestId("tunnel-steps-create")).toContainText("Networking → Tunnels");
  await expect(page.getByLabel("Team domain")).toHaveCount(0);
  await expect(page.getByLabel(/AUD/)).toHaveCount(0);

  // Paste the install command (IT Hub finds the token in it) and the internet address.
  const form = page.getByRole("form", { name: "Remote access settings" });
  await form
    .getByLabel("Tunnel token")
    .fill(`docker run cloudflare/cloudflared:latest tunnel --no-autoupdate run --token ${TOKEN}`);
  await form.getByLabel("Internet address", { exact: true }).fill(HOST);
  const steps = page.getByTestId("tunnel-steps");
  await expect(steps.getByTestId("copy-tunnel-hostname-subdomain")).toHaveText("ithub");
  await expect(steps.getByTestId("copy-tunnel-hostname-domain")).toHaveText("mercer.example");
  await expect(steps.getByTestId("copy-tunnel-service")).toHaveText("http://caddy:8080");
  await form.getByRole("button", { name: "Save and turn on" }).click();
  await expect(page.getByTestId("tunnel-saved")).toContainText("Remote access is on");
  const status = page.getByTestId("tunnel-status");
  await expect(status).toContainText(`https://${HOST}`);
  await expect(page.getByTestId("tunnel-connector")).toHaveText("No connector here");
  await expect(page.getByTestId("tunnel-token-state")).toContainText("tunnel 11111111-2222-4333-8444-555555555555");
  // Microsoft sign-in is set up here: the internet address needs its redirect URI too.
  await expect(page.getByTestId("tunnel-entra-redirect")).toContainText(`https://${HOST}/api/auth/callback/entra`);
  expect(await query("select 1 from audit_events where entity_id = 'cloudflare_tunnel_token'")).toHaveLength(1);

  // A visit without Cloudflare Access in front: the page warns. Break-glass is never offered.
  expect((await throughTunnel("/sign-in")).status).toBe(200);
  expect((await throughTunnel("/sign-in/break-glass")).status).toBe(404);
  await page.reload();
  await expect(page.getByTestId("tunnel-last-visit")).toHaveAttribute("data-access", "false");
  await expect(page.getByTestId("tunnel-last-visit")).toContainText("Add the Access application");

  // Once Access is in front, the next visit shows who it signed in.
  expect((await throughTunnel("/sign-in", "riley@ithub.test")).status).toBe(200);
  await page.reload();
  await expect(page.getByTestId("tunnel-last-visit")).toContainText(
    "signed in with Cloudflare Access (riley@ithub.test)",
  );
  await status.getByRole("button", { name: "Check it" }).click();
  await expect(page.getByTestId("tunnel-checks").locator("li", { hasText: "Visits" })).toHaveAttribute(
    "data-status",
    "ok",
  );
  await page.screenshot({ path: "test-results/remote-access-on.png", fullPage: true });

  // Off: the token stays saved for next time.
  await status.getByRole("button", { name: "Turn off remote access" }).click();
  await expect(page.getByTestId("tunnel-status")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save and turn on" })).toBeVisible();
  await expect(page.getByTestId("tunnel-token-state")).toContainText("Saved, encrypted");
});
