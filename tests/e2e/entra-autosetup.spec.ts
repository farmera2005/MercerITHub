import { expect, test } from "@playwright/test";
import { E2E_BASE_URL, GRAPH_PORT } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * "Set it up for me" for Microsoft sign-in (decision 43), against the Graph stand-in: an Admin
 * starts it, signs in at microsoft.com/devicelogin with the code (the stand-in approves it), and
 * IT Hub brings the app registration up to date. Here the client ID and secret are set on the
 * server, so it updates that app and leaves the secret alone.
 */
const STANDIN = `http://localhost:${GRAPH_PORT}`;

test("an Admin signs in once with a Microsoft admin account and IT Hub does the app registration", async ({ page }) => {
  await signInAs(page, "admin@ithub.test");
  await expectSignedIn(page, "Ada Admin");
  await page.goto("/admin/microsoft");
  const auto = page.getByTestId("entra-auto-setup");
  await expect(auto).toContainText("Set it up for me");
  await auto.getByTestId("entra-auto-start").click();

  // The code to enter at microsoft.com/devicelogin.
  const code = auto.getByTestId("entra-auto-code");
  await expect(code).toContainText("microsoft.com/devicelogin");
  await expect(code.getByTestId("copy-device-code")).toHaveText(/^[A-Z0-9]{8}$/);
  await page.screenshot({ path: "test-results/entra-autosetup-code.png", fullPage: true });

  // The admin signs in there (the stand-in approves it), and the page carries on by itself.
  await fetch(`${STANDIN}/_test/device-approve`, {
    method: "POST",
    body: JSON.stringify({ account: "admin@ithub.test" }),
  });
  const steps = auto.getByTestId("entra-auto-steps");
  await expect(steps).toBeVisible({ timeout: 20_000 });
  await expect(steps.locator('li[data-status="failed"]')).toHaveCount(0);
  await expect(steps).toContainText("Update the app registration");
  await expect(steps).toContainText("Permissions and admin consent");
  await expect(steps.locator("li", { hasText: "Client secret" })).toHaveAttribute("data-status", "skipped");
  await expect(auto.getByTestId("entra-auto-checks").locator('[data-status="failed"]')).toHaveCount(0);

  // Without AD sign-in, roles come from Entra: give a group a role.
  const [ad] = await query<{ value: unknown }>("select value from settings where key = 'ad.enabled'");
  if (ad?.value !== true) {
    const roles = auto.getByTestId("entra-role-groups");
    await roles.getByLabel("Groups for Agent").selectOption({ label: "IT Staff" });
    await roles.getByRole("button", { name: "Give these groups their roles" }).click();
    await expect(roles).toContainText("Done: 1 assignment(s) added.");
    await page.screenshot({ path: "test-results/entra-autosetup-done.png", fullPage: true });
    await roles.getByRole("button", { name: "Finish" }).click();
  }

  // What Microsoft now has: IT Hub's addresses on the app, consent, and (here) the role assignment.
  const entra = (await (await fetch(`${STANDIN}/_test/entra`)).json()) as {
    apps: Array<{ appId: string; web: { redirectUris: string[] }; appRoles: Array<{ value: string }> }>;
    grants: Array<{ scope: string }>;
  };
  const app = entra.apps.find((a) => a.appId === "ithub-dev")!;
  expect(app.web.redirectUris).toEqual(
    expect.arrayContaining([`${E2E_BASE_URL}/api/auth/callback/entra`, `${E2E_BASE_URL}/api/email/connect/callback`]),
  );
  expect(app.appRoles.map((r) => r.value)).toEqual(expect.arrayContaining(["Admin", "Agent"]));
  expect(entra.grants.some((g) => g.scope.includes("Mail.Send.Shared"))).toBe(true);
  expect(await query("select 1 from audit_events where action = 'entra.autosetup'")).toHaveLength(1);
});
