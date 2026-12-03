import { expect, test } from "@playwright/test";
import { expectSignedIn, query, signInAs } from "./helpers";
import { E2E_MAILBOX } from "./env";

/**
 * First-run setup wizard. Microsoft sign-in comes from the server environment here (the Entra
 * stand-in), so that step shows the values read-only and its checks skip Graph.
 */
const SETUP_DONE = `{"completedAt": "2026-01-01T00:00:00.000Z", "steps": {}}`;

test.describe("setup wizard", () => {
  test.beforeAll(async () => {
    await query("delete from system_state where key = 'setup'");
    // The mailbox's way in back to the default, so the Email step can switch it to the app again
    // (an earlier run, as with --repeat-each, leaves the app in use and no "Use this" to click).
    await query("delete from settings where key = 'email.connection'");
  });
  test.afterAll(async () => {
    // Leave the install "set up" for the other specs, whatever happened here.
    await query(
      `insert into system_state (key, value, updated_at) values ('setup', $1::jsonb, now())
       on conflict (key) do update set value = system_state.value || jsonb_build_object('completedAt', $2::text)`,
      [SETUP_DONE, "2026-01-01T00:00:00.000Z"],
    );
  });

  test("people without admin rights aren't sent to it and can't open it", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await expectSignedIn(page, "Alex Agent");
    const res = await page.goto("/setup");
    expect(res?.status()).toBe(404);
  });

  test("an admin is taken through every step on first sign-in, then lands home", async ({ page, browser, baseURL }) => {
    await signInAs(page, "admin@ithub.test");
    await expect(page).toHaveURL(/\/setup\/welcome$/);
    await page.getByTestId("setup-start").click();

    // Address and HTTPS: APP_URL is set on this server, so there's nothing to change.
    await expect(page).toHaveURL(/\/setup\/address$/);
    await expect(page.getByText("The address is set on the server")).toBeVisible();
    await page.getByTestId("setup-continue").click();

    // Active Directory: skipped here (active-directory.spec.ts sets it up).
    await expect(page).toHaveURL(/\/setup\/active-directory$/);
    await expect(page.getByLabel("Domain controllers")).toBeVisible();
    await page.getByRole("button", { name: "Skip for now" }).click();

    // Microsoft sign-in: set on the server, so read-only; the check reaches the stand-in.
    await expect(page).toHaveURL(/\/setup\/microsoft$/);
    await expect(page.getByLabel("Directory (tenant) ID")).toBeDisabled();
    await expect(page.getByTestId("copy-redirect-uri")).toHaveText(`${baseURL}/api/auth/callback/entra`);
    await page.getByRole("button", { name: "Check", exact: true }).click();
    const checks = page.getByTestId("entra-checks");
    await expect(checks.locator("li").first()).toHaveAttribute("data-status", "ok");
    await expect(checks.locator('li[data-status="skipped"]')).toHaveCount(2);

    // Test sign-in: someone signs in with Microsoft in another window; the page notices.
    await page.getByRole("button", { name: "Start the test" }).click();
    await expect(page.getByTestId("sign-in-test")).toContainText("Waiting for a Microsoft sign-in");
    const other = await browser.newContext({ baseURL });
    const otherPage = await other.newPage();
    await signInAs(otherPage, "admin@ithub.test");
    await expect(page.getByTestId("sign-in-test-result")).toContainText("Ada Admin signed in with Microsoft as Admin", {
      timeout: 15_000,
    });
    await other.close();
    await page.getByTestId("setup-continue").click();

    // Email: the mailbox, the advanced way in (the app scoped by Exchange, with its PowerShell),
    // and the check against the Graph stand-in. Email stays off.
    await expect(page).toHaveURL(/\/setup\/email$/);
    await page.getByLabel("Mailbox address").fill(E2E_MAILBOX);
    await page.getByTestId("save-email").click();
    await page.getByTestId("connection-app").check();
    await expect(page.getByTestId("exchange-commands")).toContainText(`PrimarySmtpAddress -eq '${E2E_MAILBOX}'`);
    await page.getByRole("button", { name: "Use this" }).click();
    await expect(page.getByText("App access scoped by Exchange (advanced) · in use")).toBeVisible();
    await page.getByTestId("check-mailbox").click();
    const mailChecks = page.getByTestId("mailbox-checks");
    await expect(mailChecks.locator("li")).toHaveCount(3);
    await expect(mailChecks.locator('li[data-status="ok"]')).toHaveCount(3);
    await expect(page.getByTestId("email-status")).toContainText("Email is off");
    await page.getByTestId("setup-continue").click();

    // AI: the two keys, checked against the AI stand-in. AI stays off.
    await expect(page).toHaveURL(/\/setup\/ai$/);
    await page.getByLabel("Anthropic API key").fill("sk-e2e-anthropic");
    await page.getByLabel("Voyage AI API key").fill("voyage-e2e");
    await page.getByTestId("save-ai-keys").click();
    await expect(page.getByLabel("Anthropic API key")).toHaveValue("");
    await page.getByTestId("check-ai").click();
    const aiChecks = page.getByTestId("ai-checks");
    await expect(aiChecks.locator('li[data-status="ok"]')).toHaveCount(4);
    await expect(page.getByTestId("ai-status")).toContainText("AI is off");
    await page.getByTestId("setup-continue").click();

    // Sites: add one, with an Entra office location.
    await expect(page).toHaveURL(/\/setup\/sites$/);
    const site = `Wizard Site ${Date.now()}`;
    await page.getByLabel("Name", { exact: true }).fill(site);
    await page.getByLabel("Office locations in Entra").fill(`${site} Office`);
    await page.getByRole("button", { name: "Add site" }).click();
    await expect(page.getByTestId("sites")).toContainText(site);
    await page.getByTestId("setup-continue").click();

    // Settings: saving unchanged values is fine.
    await expect(page).toHaveURL(/\/setup\/settings$/);
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    await page.getByTestId("setup-continue").click();

    // BookStack: skipped.
    await expect(page).toHaveURL(/\/setup\/bookstack$/);
    await page.getByRole("button", { name: "Skip for now" }).click();

    // Finish: the summary, then home. Break-glass stays on (box left unticked).
    await expect(page).toHaveURL(/\/setup\/finish$/);
    const summary = page.getByTestId("setup-summary");
    await expect(summary.getByRole("listitem")).toHaveText([
      "DoneAddress and HTTPS",
      "SkippedActive Directory",
      "DoneMicrosoft sign-in",
      "DoneEmail",
      "DoneAI",
      "DoneSites",
      "DoneSettings and alerts",
      "SkippedBookStack import",
    ]);
    await expect(page.getByTestId("disable-breakglass")).not.toBeChecked();
    await page.getByTestId("finish-setup").click();
    await expectSignedIn(page, "Ada Admin");

    // Finished: home stays home, and it's all in the audit log.
    await page.goto("/");
    await expect(page).toHaveURL(/\/$/);
    const [state] = await query<{ value: { completedAt?: string } }>(
      "select value from system_state where key = 'setup'",
    );
    expect(state!.value.completedAt).toBeTruthy();
    const actions = (
      await query<{ action: string }>(
        "select action from audit_events where action like 'setup.%' or action = 'site.create' order by created_at",
      )
    ).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["setup.step", "site.create", "setup.complete"]));
    const [mapped] = await query<{ office_location_aliases: string[] }>(
      "select office_location_aliases from sites where name = $1",
      [site],
    );
    expect(mapped!.office_location_aliases).toEqual([`${site} Office`]);
  });
});
