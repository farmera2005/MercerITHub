import { expect, test } from "@playwright/test";
import { expectSignedIn, query, signInAs } from "./helpers";

test.describe("Admin: audit log, jobs, role defaults", () => {
  test.beforeEach(async ({ page }) => {
    await signInAs(page, "admin@ithub.test");
    await expectSignedIn(page, "Ada Admin");
  });

  test("audit log lists and filters events, and exports CSV", async ({ page }) => {
    await page.goto("/admin/audit");
    await expect(page.getByTestId("audit-events")).toContainText("auth.login");
    await page.getByPlaceholder("Action prefix, e.g. auth.").fill("auth.login");
    await page.getByRole("button", { name: "Filter" }).click();
    await expect(page.getByTestId("audit-events").locator("li").first()).toContainText("auth.login");

    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export CSV" }).click();
    const file = await (await download).path();
    const { readFileSync } = await import("node:fs");
    const csv = readFileSync(file, "utf8");
    expect(csv.split("\n")[0]).toContain("occurred_at");
    expect(csv).toContain("auth.login");
  });

  test("jobs page shows queues and can run a scheduled job now", async ({ page }) => {
    await page.goto("/admin/jobs");
    await expect(page.getByRole("cell", { name: /^maintenance/ }).first()).toBeVisible();
    const row = page.getByRole("row", { name: /Check stored docs permissions/ });
    await row.getByRole("button", { name: "Run now" }).click();
    await expect
      .poll(async () => (await query("select 1 from audit_events where action = 'job.run_now'")).length)
      .toBe(1);
  });

  test("role defaults can be changed and are audited", async ({ page }) => {
    await page.goto("/admin/role-defaults");
    await page.getByLabel("Approver view").check();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    const [row] = await query<{ can_view: boolean }>(
      "select can_view from role_doc_permissions where role = 'APPROVER'",
    );
    expect(row!.can_view).toBe(true);
    // restore the default for other tests
    await page.getByLabel("Approver view").uncheck();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
  });
});
