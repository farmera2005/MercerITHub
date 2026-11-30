import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { signInAs } from "./helpers";

const BOOK = "/books/backup-runbooks";
const PAGE = `${BOOK}/page/nightly-backup-check`;

async function download(page: Page, item: RegExp) {
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  await page.getByRole("menuitem", { name: item }).click();
  const d = await pending;
  return { name: d.suggestedFilename(), body: await readFile((await d.path())!) };
}

test.describe.serial("export and print", () => {
  test("a knowledge manager writes a page to export", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await page.goto("/shelves/infrastructure");
    await page.getByRole("link", { name: "New book" }).click();
    await page.getByLabel("Name").fill("Backup Runbooks");
    await page.getByRole("button", { name: "Create book" }).click();
    await expect(page.getByRole("heading", { name: "Backup Runbooks" })).toBeVisible();
    await page.goto(`${BOOK}/page/new`);
    await page.getByLabel("Title").fill("Nightly backup check");
    await page.getByRole("button", { name: "Create page" }).click();
    await expect(page).toHaveURL(/\/edit$/);
    await page.getByTestId("editor").click();
    await page.getByLabel("Block type").selectOption("h2");
    await page.keyboard.type("Check the jobs");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Open the Veeam console and confirm last night's jobs succeeded.");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Warning callout" }).click();
    await page.keyboard.type("Never delete restore points by hand.");
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page).toHaveURL(new RegExp(`${PAGE}$`));
  });

  test("a page downloads as a web page, Markdown and PDF", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto(PAGE);
    const html = await download(page, /Web page/);
    expect(html.name).toBe("nightly-backup-check.html");
    const text = html.body.toString();
    expect(text).toContain("<style>");
    expect(text).toContain("Nightly backup check");
    expect(text).toContain('data-callout="warning"');

    const md = await download(page, /Markdown/);
    expect(md.name).toBe("nightly-backup-check.md");
    expect(md.body.toString()).toMatch(/^# Nightly backup check\n/);
    expect(md.body.toString()).toMatch(/:::callout \{[^}]*variant="warning"\}\n+Never delete restore points by hand\./);

    const pdf = await download(page, /PDF/);
    expect(pdf.name).toBe("nightly-backup-check.pdf");
    expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");
  });

  test("a book export runs in the background and downloads from Exports", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto(BOOK);
    await page.getByRole("button", { name: "Export" }).click();
    await page.getByRole("menuitem", { name: /Markdown/ }).click();
    await expect(page).toHaveURL(/\/exports$/);
    const row = page.getByTestId("export-row").first();
    await expect(row).toContainText("Backup Runbooks");
    await expect(row).toContainText("Ready", { timeout: 30_000 }); // the page refreshes itself while building
    const pending = page.waitForEvent("download");
    await row.getByRole("link", { name: /backup-runbooks\.zip/ }).click();
    const files = unzipSync(await readFile((await (await pending).path())!));
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining(["backup-runbooks/README.md", "backup-runbooks/01-nightly-backup-check.md"]),
    );
    expect(strFromU8(files["backup-runbooks/README.md"]!)).toContain("[Nightly backup check]");
  });

  test("the print view shows only the content, with labelled callouts", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await signInAs(page, "agent@ithub.test");
    await page.goto(PAGE);
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("banner")).toBeHidden();
    await expect(page.getByRole("button", { name: "Export" })).toBeHidden();
    await expect(page.locator("aside").first()).toBeHidden();
    await expect(page.getByTestId("feedback")).toBeHidden();
    await expect(page.getByTestId("page-content")).toBeVisible();
    const label = await page
      .locator('[data-callout="warning"]')
      .evaluate((el) => getComputedStyle(el, "::before").content);
    expect(label).toBe('"WARNING"');
  });
});
