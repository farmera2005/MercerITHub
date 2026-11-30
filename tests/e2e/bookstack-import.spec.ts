import { expect, test, type Page } from "@playwright/test";
import { signInAs } from "./helpers";

/**
 * Admin → Imports against the pre-v23 BookStack fixture (docker/test/bookstack), through the
 * real worker. Runs only when BOOKSTACK_URL is set (the bookstack-import CI job).
 */
const URL_ = process.env.BOOKSTACK_URL;
const TOKEN_ID = process.env.BOOKSTACK_TOKEN_ID ?? "ithubfixturetokenid0000000000000";
const TOKEN_SECRET = process.env.BOOKSTACK_TOKEN_SECRET ?? "ithubfixturesecret00000000000000";

async function startImport(page: Page, dryRun: boolean) {
  await page.goto("/admin/imports");
  await page.getByLabel("BookStack address").fill(URL_!);
  await page.getByLabel("API token ID").fill(TOKEN_ID);
  await page.getByLabel("API token secret").fill(TOKEN_SECRET);
  const box = page.getByLabel(/Dry run/);
  if (dryRun) await box.check();
  else await box.uncheck();
  await page.getByRole("button", { name: "Start import" }).click();
  await expect(page).toHaveURL(/\/admin\/imports\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("import-status")).toHaveText("Finished", { timeout: 90_000 });
}

test.describe.serial("BookStack import", () => {
  test.skip(!URL_, "BOOKSTACK_URL not set (start docker/test/bookstack to run this)");

  test("an admin runs a dry run, then the import, from Admin → Imports", async ({ page }) => {
    test.setTimeout(240_000);
    await signInAs(page, "admin@ithub.test");
    await expect(page.getByTestId("welcome")).toBeVisible();

    await startImport(page, true);
    await expect(page.getByRole("heading", { name: /Dry run from/ })).toBeVisible();
    const pagesRow = page.getByTestId("import-counts").getByRole("row", { name: /pages/i });
    await expect(pagesRow).toContainText("6");
    await expect(page.getByText(/doesn't expose item permissions/)).toBeVisible();

    await startImport(page, false);
    await expect(page.getByTestId("import-counts").getByRole("row", { name: /pages/i })).toContainText("6");
  });

  test("imported pages render with images, callouts and working links", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await expect(page.getByTestId("welcome")).toBeVisible();
    await page.goto("/books/networking/page/fortigate-basics");
    const content = page.getByTestId("page-content");
    await expect(content.locator('div[data-callout="warning"]')).toContainText("Never push config");
    // The image is served once the worker's virus scan marks it clean.
    const img = content.locator('img[src^="/api/files/"]');
    await expect(async () => {
      await page.reload();
      expect(await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    }).toPass({ timeout: 30_000 });

    await content.getByRole("link", { name: "client install" }).click();
    await expect(page).toHaveURL(/\/books\/networking\/page\/vpn-setup#bkmrk-client-install$/);
    await expect(page.locator("#bkmrk-client-install")).toHaveText(/Client install/);
  });
});
