import { expect, test } from "@playwright/test";
import { expectSignedIn, query, signInAs } from "./helpers";

test.describe("Admin: users and groups", () => {
  test("non-admins get a 404 for /admin", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await expectSignedIn(page, "Alex Agent");
    const res = await page.goto("/admin/users");
    expect(res?.status()).toBe(404);
  });

  test("an admin lists users and opens a profile", async ({ page }) => {
    await signInAs(page, "admin@ithub.test");
    await expectSignedIn(page, "Ada Admin");
    await page.getByRole("link", { name: "Admin" }).click();
    await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
    await page.getByPlaceholder("Name, email or department").fill("ada");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("link", { name: "Ada Admin" }).click();
    await expect(page.getByRole("heading", { name: "Ada Admin" })).toBeVisible();
    await expect(page.getByText("auth.login").first()).toBeVisible();
  });

  test("an admin registers an Entra group (audited)", async ({ page }) => {
    await signInAs(page, "admin@ithub.test");
    await expectSignedIn(page, "Ada Admin");
    await page.goto("/admin/groups");
    await expect(page.getByRole("link", { name: "IT-Security" })).toBeVisible(); // seeded
    // A refused registration keeps what was typed.
    await page.getByLabel("Object ID").fill("not-a-guid");
    await page.getByLabel("Name").fill("Network Team");
    await page.getByRole("button", { name: "Register group" }).click();
    await expect(page.getByText("Enter the group's Object ID (a GUID) from Entra ID.")).toBeVisible();
    await expect(page.getByLabel("Name")).toHaveValue("Network Team");

    await page.getByLabel("Object ID").fill("d0000000-0000-4000-8000-000000000042");
    await page.getByRole("button", { name: "Register group" }).click();
    await expect(page.getByText("Group registered.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Network Team" })).toBeVisible();
    await expect(page.getByLabel("Object ID")).toHaveValue(""); // cleared for the next group
    expect(await query("select 1 from audit_events where action = 'group.register'")).toHaveLength(1);

    await page.getByRole("link", { name: "IT-Security" }).click();
    await expect(page.getByRole("link", { name: "Sam Security" })).toBeVisible();
  });
});
