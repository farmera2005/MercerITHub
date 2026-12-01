import { expect, test } from "@playwright/test";
import { expectSignedIn, query } from "./helpers";
import { totp } from "./totp";

/**
 * First visit to a brand-new install (decision 25): the first visitor creates the admin account.
 * The e2e database isn't brand new (admins have signed in, the seed marks it taken), so the test
 * makes it look new, then puts everything back.
 */
test.describe.serial("first visit", () => {
  let saved: Array<{ id: string; last_login_at: Date | null }> = [];

  test.beforeAll(async () => {
    saved = await query("select id, last_login_at from users where kind = 'BREAK_GLASS' or 'ADMIN' = any(roles)");
    await query("update users set last_login_at = null where kind = 'BREAK_GLASS' or 'ADMIN' = any(roles)");
    await query("delete from system_state where key = 'install.owner'");
  });

  test.afterAll(async () => {
    await query("update users set is_active = false where username = 'firstadmin'");
    for (const u of saved) await query("update users set last_login_at = $2 where id = $1", [u.id, u.last_login_at]);
    await query(
      `insert into system_state (key, value, updated_at) values ('install.owner', '{"seeded": true}', now())
       on conflict (key) do update set value = '{"seeded": true}'`,
    );
  });

  test("the first visitor creates the admin account, adds the authenticator and signs in", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/welcome$/);
    await expect(page.getByRole("heading", { level: 3 }).or(page.getByText(/Welcome to/))).toBeVisible();

    await page.getByLabel("Username").fill("firstadmin");
    // The browser enforces the length; the server checks the two passwords match.
    await page.getByLabel("Password", { exact: true }).fill("first-Admin-Password-2026");
    await page.getByLabel("Password again").fill("first-Admin-Password-2027");
    await page.getByRole("button", { name: "Create the admin account" }).click();
    await expect(page.getByText("The two passwords don't match.")).toBeVisible();

    const password = "first-Admin-Password-2026";
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByLabel("Password again").fill(password);
    await page.getByRole("button", { name: "Create the admin account" }).click();

    const done = page.getByTestId("claim-done");
    await expect(done.getByLabel("QR code for the authenticator app").locator("svg")).toBeVisible();
    await expect(page.getByTestId("backup-codes").locator("li")).not.toHaveCount(0);
    const secret = (await page.getByTestId("copy-totp-secret").innerText()).trim();

    await page.getByTestId("claim-continue").click();
    await expect(page).toHaveURL(/\/sign-in\/break-glass\?username=firstadmin$/);
    await expect(page.getByLabel("Username")).toHaveValue("firstadmin");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("Authenticator code").fill(totp(secret));
    await page.getByRole("button", { name: "Sign in" }).click();
    await expectSignedIn(page, "Break-glass admin");

    const [claim] = await query<{ summary: string }>("select summary from audit_events where action = 'setup.claim'");
    expect(claim!.summary).toMatch(/First admin account "firstadmin" created from/);
  });

  test("after that, the page is gone", async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ baseURL });
    const page = await ctx.newPage();
    await page.goto("/welcome");
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByTestId("sign-in-microsoft")).toBeVisible();
    await ctx.close();
  });
});
