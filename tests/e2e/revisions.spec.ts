import { expect, test, type Page } from "@playwright/test";
import { expectSignedIn, query, signInAs } from "./helpers";

async function writeMarkdownAndSave(page: Page, markdown: string, button: string, summary?: string) {
  await page.getByRole("tab", { name: "Markdown" }).click();
  await page.getByTestId("markdown-editor").fill(markdown);
  if (summary) await page.getByLabel("Change summary").fill(summary);
  await page.getByRole("button", { name: button }).click();
  await expect(page).not.toHaveURL(/\/edit$/);
}

test.describe.serial("revisions: diff, restore, review (acceptance criterion 3)", () => {
  test("two revisions diff side by side and restore correctly", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await expectSignedIn(page, "Kim Knowledge");
    await page.goto("/shelves/infrastructure");
    await page.getByRole("link", { name: "New book" }).click();
    await page.getByLabel("Name").fill("Backups");
    await page.getByRole("button", { name: "Create book" }).click();
    await expect(page.getByRole("heading", { name: "Backups" })).toBeVisible();
    await page.goto("/books/backups/page/new");
    await page.getByLabel("Title").fill("Veeam restore");
    await page.getByRole("button", { name: "Create page" }).click();
    await expect(page).toHaveURL(/\/edit$/);

    await writeMarkdownAndSave(
      page,
      "## Restore a VM\n\nOpen the Veeam console on BKP01.\n\nPick the latest restore point.\n",
      "Publish",
      "First version",
    );
    await page.goto("/books/backups/page/veeam-restore/edit");
    await writeMarkdownAndSave(
      page,
      "## Restore a VM\n\nOpen the Veeam console on BKP02.\n\nPick the latest restore point.\n\nCall the vendor if it fails.\n",
      "Publish",
      "New server",
    );

    // History lists both; compare v1 → v2 side by side
    await page.goto("/books/backups/page/veeam-restore/history");
    await expect(page.getByTestId("revision-list").locator("tbody tr")).toHaveCount(2);
    await page.getByRole("button", { name: "Compare selected versions" }).click();
    const diff = page.getByTestId("diff");
    await expect(diff.locator('[data-kind="changed"] del')).toHaveText("BKP01");
    await expect(diff.locator('[data-kind="changed"] ins')).toHaveText("BKP02");
    await expect(diff.locator('[data-kind="added"]')).toContainText("Call the vendor if it fails.");
    await expect(diff.locator('[data-kind="same"]').first()).toContainText("Restore a VM");

    // Restore v1 → becomes v3 with v1's content, live
    await page.goto("/books/backups/page/veeam-restore/history");
    page.once("dialog", (d) => d.accept());
    await page.getByRole("row", { name: /v1/ }).getByRole("button", { name: "Restore" }).click();
    await expect(page).toHaveURL(/\/books\/backups\/page\/veeam-restore$/);
    const content = page.getByTestId("page-content");
    await expect(content).toContainText("BKP01");
    await expect(content).not.toContainText("Call the vendor");
    const revs = await query<{ version: number; state: string; restored: boolean; text: string }>(
      `select r.version, r.state, r.restored_from_id is not null as restored, r.text
       from page_revisions r join pages p on p.id = r.page_id where p.slug = 'veeam-restore' order by r.version`,
    );
    expect(revs.map((r) => [r.version, r.state, r.restored])).toEqual([
      [1, "PUBLISHED", false],
      [2, "PUBLISHED", false],
      [3, "PUBLISHED", true],
    ]);
    expect(revs[2]!.text).toBe(revs[0]!.text);
  });

  test("an agent submits an edit; a knowledge manager approves it from the review queue", async ({ page, browser }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto("/books/backups/page/veeam-restore/edit");
    await writeMarkdownAndSave(
      page,
      "## Restore a VM\n\nOpen the Veeam console on BKP01.\n\nPick yesterday's restore point.\n",
      "Submit for review",
      "Use yesterday",
    );
    await expect(page.getByTestId("edit-in-review")).toBeVisible();
    await page.goto("/");
    await expect(page.getByTestId("my-drafts")).toContainText("waiting for review");

    const ctx = await browser.newContext();
    const km = await ctx.newPage();
    await signInAs(km, "km@ithub.test");
    // Every page waiting for review, this one among them (other specs leave theirs, e.g. a Known error page).
    const [waiting] = await query<{ n: number }>(
      `select count(*)::int as n from page_revisions r join pages p on p.id = r.page_id
       where r.state = 'IN_REVIEW' and p.deleted_at is null`,
    );
    expect(waiting!.n).toBeGreaterThanOrEqual(1);
    await expect(km.getByTestId("review-count")).toHaveText(String(waiting!.n));
    await km.getByRole("link", { name: /Reviews/ }).click();
    await km.getByTestId("review-queue").getByRole("link", { name: "Veeam restore" }).click();
    await expect(km.getByTestId("diff").locator("ins")).toContainText("yesterday's");
    await km.getByRole("button", { name: "Approve and publish" }).click();
    await expect(km).toHaveURL(/veeam-restore$/);
    await expect(km.getByTestId("page-content")).toContainText("yesterday's restore point");
    await ctx.close();
  });

  test("a rejected edit goes back to its author with the comment; the live version stays", async ({
    page,
    browser,
  }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto("/books/backups/page/veeam-restore/edit");
    await writeMarkdownAndSave(page, "## Restore a VM\n\nJust reboot it.\n", "Submit for review");

    const ctx = await browser.newContext();
    const km = await ctx.newPage();
    await signInAs(km, "km@ithub.test");
    await km.goto("/reviews");
    await km.getByTestId("review-queue").getByRole("link", { name: "Veeam restore" }).click();
    await km.getByRole("button", { name: "Reject" }).click();
    await expect(km.getByText(/Say why/)).toBeVisible(); // comment required
    await km.getByLabel("Review comment").fill("Rebooting loses the restore session.");
    await km.getByRole("button", { name: "Reject" }).click();
    await expect(km).toHaveURL(/\/reviews$/);
    await ctx.close();

    await page.goto("/");
    await expect(page.getByTestId("my-drafts")).toContainText("rejected: Rebooting loses the restore session.");
    await page.goto("/books/backups/page/veeam-restore");
    await expect(page.getByTestId("page-content")).toContainText("yesterday's restore point");
  });
});
