import { expect, test } from "@playwright/test";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Admin → AI (PLAN.md §12.2), against the AI stand-in: keys, the check, turning AI on, the
 * settings. AI is turned off again at the end, for the other specs.
 */
test.describe.serial("Admin → AI", () => {
  test("an Admin enters the keys, checks them, turns AI on, changes the budget, and turns it off", async ({ page }) => {
    await signInAs(page, "admin@ithub.test");
    await expectSignedIn(page, "Ada Admin");
    await page.goto("/admin/ai");
    await page.getByLabel("Anthropic API key").fill("sk-e2e-anthropic");
    await page.getByLabel("Voyage AI API key").fill("voyage-e2e");
    await page.getByTestId("save-ai-keys").click();
    await expect(page.getByText("Saved. Leave empty to keep it.").first()).toBeVisible();
    await page.getByTestId("check-ai").click();
    await expect(page.getByTestId("ai-checks").locator('li[data-status="ok"]')).toHaveCount(4);

    await page.getByTestId("ai-on").click();
    await expect(page.getByTestId("ai-status")).toContainText("AI is on");
    await page.screenshot({ path: "test-results/ai-admin.png", fullPage: true });

    await page.getByLabel("Monthly budget (USD)").fill("650");
    await page.getByTestId("ai-feature-digest").uncheck();
    await page.getByTestId("save-ai-settings").click();
    await expect(page.getByTestId("ai-status")).toContainText("of $650.00");
    const [row] = await query<{ value: unknown }>("select value from settings where key = 'ai.features'");
    expect(row!.value).toMatchObject({ digest: false, ask: true });

    await page.getByRole("button", { name: "Turn AI off" }).click();
    await expect(page.getByTestId("ai-status")).toContainText("AI is off");
  });

  test("agents and Knowledge Managers can't open Admin → AI", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    expect((await page.goto("/admin/ai"))?.status()).toBe(404);
  });
});
