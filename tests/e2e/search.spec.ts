import { expect, test } from "@playwright/test";
import { signInAs } from "./helpers";

const PAGE = "/books/scale-printers/page/zebra-label-jam";

test.describe.serial("search", () => {
  test("a knowledge manager publishes a page to search for", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await page.goto("/shelves/network");
    await page.getByRole("link", { name: "New book" }).click();
    await page.getByLabel("Name").fill("Scale Printers");
    await page.getByRole("button", { name: "Create book" }).click();
    await expect(page.getByRole("heading", { name: "Scale Printers" })).toBeVisible();
    await page.goto("/books/scale-printers/page/new");
    await page.getByLabel("Title").fill("Zebra label jam");
    await page.getByRole("button", { name: "Create page" }).click();
    await expect(page).toHaveURL(/\/edit$/);
    await page.getByTestId("editor").click();
    await page.getByLabel("Block type").selectOption("h2");
    await page.keyboard.type("Clearing the jam");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Open the cover and peel off the stuck label backing, then press feed twice.");
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page).toHaveURL(new RegExp(`${PAGE}$`));
  });

  test("quick search (Ctrl+K) jumps to the matching paragraph", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await expect(page.getByTestId("welcome")).toBeVisible();
    await page.keyboard.press("Control+k");
    const box = page.getByRole("combobox", { name: "Search docs" });
    await expect(box).toBeFocused();
    await box.fill("label backing");
    const first = page.getByTestId("quick-search-result").first();
    await expect(first).toContainText("Zebra label jam");
    await expect(first).toContainText("Clearing the jam");
    await expect(first.locator("mark").first()).toHaveText(/label/i);
    await box.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${PAGE}#b[a-z0-9]{8}$`));
    const anchor = new URL(page.url()).hash.slice(1);
    await expect(page.getByTestId("page-content").locator(`#${anchor}`)).toContainText("peel off the stuck label");
  });

  test("results page: snippets, filters and the API", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto("/search?q=feed+twice");
    const result = page.getByTestId("search-result").filter({ hasText: "Zebra label jam" });
    await expect(result).toBeVisible();
    await expect(result.locator("mark")).toHaveText(["feed", "twice"]);
    await expect(result.getByRole("link", { name: "Zebra label jam" })).toHaveAttribute("href", /#b[a-z0-9]{8}$/);

    await page.getByLabel("Type").selectOption("book");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page).toHaveURL(/type=book/);
    await expect(page.getByTestId("search-summary")).toHaveText("No results.");

    await page.goto("/search?q=zebra+book:scale-printers");
    await expect(page.getByTestId("search-result")).toHaveCount(1);

    const api = await page.request.get("/api/v1/search?q=zebra");
    expect(api.status()).toBe(200);
    const body = (await api.json()) as { total: number; results: Array<{ title: string; url: string }> };
    expect(body.results.map((r) => r.title)).toContain("Zebra label jam");
  });

  test("requesters never see pages outside their shelves", async ({ page }) => {
    await signInAs(page, "requester@ithub.test");
    await page.goto("/search?q=zebra");
    await expect(page.getByTestId("search-summary")).toHaveText("No results.");
    const api = await page.request.get("/api/v1/search?q=zebra");
    expect(((await api.json()) as { total: number }).total).toBe(0);
  });
});
