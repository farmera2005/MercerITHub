import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { BREAKGLASS_STATE_FILE } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";
import { totp } from "./totp";

test.describe("Entra ID sign-in (stand-in)", () => {
  test("anonymous visitors are sent to sign-in", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByTestId("sign-in-microsoft")).toBeVisible();
  });

  test("opened at another address, the sign-in page links to the configured one", async ({ page, baseURL }) => {
    // Sign-in only works at APP_URL (localhost here), so 127.0.0.1 gets a pointer, not a dead button.
    await page.goto(baseURL!.replace("localhost", "127.0.0.1") + "/sign-in");
    await expect(page.getByTestId("wrong-address")).toBeVisible();
    await expect(page.getByTestId("wrong-address").getByRole("link")).toHaveAttribute("href", `${baseURL}/sign-in`);
    await expect(page.getByTestId("sign-in-microsoft")).toHaveCount(0);
  });

  test("an agent signs in and sees their role; no Admin link", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await expectSignedIn(page, "Alex Agent");
    await page.getByTestId("user-menu").click();
    await expect(page.getByTestId("user-roles")).toHaveText("Agent");
    await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);

    const [user] = await query<{ roles: string; kind: string; last_login_at: Date | null; entra_object_id: string }>(
      "select roles::text, kind, last_login_at, entra_object_id from users where email = $1",
      ["agent@ithub.test"],
    );
    expect(user).toMatchObject({
      roles: "{AGENT}",
      kind: "ENTRA",
      entra_object_id: "a0000000-0000-4000-8000-000000000001",
    });
    expect(user!.last_login_at).not.toBeNull();
    const tokens = await query(
      "select 1 from accounts where provider_id = 'entra' and (id_token is not null or access_token is not null)",
    );
    expect(tokens).toHaveLength(0); // Entra tokens are wiped after sign-in
    const audits = await query("select 1 from audit_events where action = 'auth.login'");
    expect(audits.length).toBeGreaterThan(0);
  });

  test("an admin sees the Admin link", async ({ page }) => {
    await signInAs(page, "admin@ithub.test");
    await expectSignedIn(page, "Ada Admin");
    await expect(page.getByRole("link", { name: "Admin" })).toBeVisible();
  });

  test("a requester (no app roles) signs in as Requester", async ({ page }) => {
    await signInAs(page, "requester@ithub.test");
    await expectSignedIn(page, "Riley Requester");
    await page.getByTestId("user-menu").click();
    await expect(page.getByTestId("user-roles")).toHaveText("Requester");
  });

  test("multiple app roles are combined", async ({ page }) => {
    await signInAs(page, "multi@ithub.test");
    await expectSignedIn(page, "Morgan Multirole");
    await page.getByTestId("user-menu").click();
    await expect(page.getByTestId("user-roles")).toHaveText("Agent · Knowledge Manager");
  });

  test("a pre-synced user is linked by email, keeping group memberships", async ({ page }) => {
    await signInAs(page, "secagent@ithub.test");
    await expectSignedIn(page, "Sam Security");
    const rows = await query<{ n: string }>(
      "select count(*)::text as n from users where email = 'secagent@ithub.test'",
    );
    expect(rows[0]!.n).toBe("1");
  });

  test("guests are refused", async ({ page }) => {
    await signInAs(page, "guest@partner.test");
    await expect(page).toHaveURL(/\/sign-in\?error=guest/);
    await expect(page.getByTestId("sign-in-error")).toContainText("Guest accounts");
    expect(await query("select 1 from users where email = 'guest@partner.test'")).toHaveLength(0);
  });

  test("users from another tenant are refused", async ({ page }) => {
    await signInAs(page, "outsider@other.test");
    await expect(page).toHaveURL(/\/sign-in\?error=wrong_tenant/);
    await expect(page.getByTestId("sign-in-error")).toContainText("isn't from the Mercer Landmark directory");
  });

  test("signing out ends the session", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await expectSignedIn(page, "Alex Agent");
    await page.getByTestId("user-menu").click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
  });
});

test.describe("break-glass admin", () => {
  const creds = () =>
    JSON.parse(readFileSync(BREAKGLASS_STATE_FILE, "utf8")) as {
      username: string;
      password: string;
      totpSecret: string;
    };

  test("signs in with password + TOTP from an allowed address, and is audited", async ({ page }) => {
    const { username, password, totpSecret } = creds();
    await page.goto("/sign-in");
    await page.getByRole("link", { name: /Emergency access/ }).click();
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("Authenticator code").fill(totp(totpSecret));
    await page.getByRole("button", { name: "Sign in" }).click();
    await expectSignedIn(page, "Break-glass admin");
    await expect(page.getByRole("link", { name: "Admin" })).toBeVisible();

    const actions = (
      await query<{ action: string }>("select action from audit_events where action like 'auth.breakglass.%'")
    ).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["auth.breakglass.password_ok", "auth.breakglass.login"]));
  });

  test("a wrong password is refused and audited", async ({ page }) => {
    const { username } = creds();
    await page.goto("/sign-in/break-glass");
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password").fill("wrong-password-123");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByTestId("break-glass-error")).toBeVisible();
    await expect(page.getByLabel("Username")).toHaveValue(username); // the form isn't reset
    expect(await query("select 1 from audit_events where action = 'auth.breakglass.password_failed'")).not.toHaveLength(
      0,
    );
  });
});
