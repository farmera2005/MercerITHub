import { expect, test, type Page } from "@playwright/test";
import { E2E_BASE_URL } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Admin → service desk settings (PLAN.md §10.3.2). One sign-in for the whole file: signing in
 * before every test would run into the sign-in rate limit on a full CI run.
 */
test.describe.serial("Admin: service desk settings", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await signInAs(page, "admin@ithub.test");
    await expectSignedIn(page, "Ada Admin");
  });

  test.afterAll(async () => {
    await page.context().close();
  });

  test("agents can't open the settings", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: E2E_BASE_URL });
    const agent = await ctx.newPage();
    await signInAs(agent, "agent@ithub.test");
    await expectSignedIn(agent, "Alex Agent");
    expect((await agent.goto("/admin/sla"))?.status()).toBe(404);
    await ctx.close();
  });

  test("services, categories and an assignment group", async () => {
    await page.goto("/admin/services");
    await expect(page.getByTestId("services")).toContainText("AgVantage");
    const service = page.getByRole("form", { name: "Service" });
    await service.getByLabel("Name").fill("Scale house");
    await service.getByLabel("Site system").check();
    await service.getByRole("button", { name: "Add service" }).click();
    await expect(page.getByTestId("services")).toContainText("Scale house");

    const category = page.getByRole("form", { name: "Category" });
    await category.getByLabel("Name").fill("Scales");
    await category.getByLabel("Under").selectOption({ label: "Hardware" });
    await category.getByRole("button", { name: "Add category" }).click();
    await expect(page.getByTestId("categories")).toContainText("Scales");
    await page.screenshot({ path: "test-results/servicedesk-services.png", fullPage: true });

    await page.goto("/admin/assignment-groups");
    await expect(page.getByTestId("assignment-groups")).toContainText("Service Desk");
    const group = page.getByRole("form", { name: "Assignment group" });
    await group.getByLabel("Name").fill("Infrastructure");
    await group.getByLabel("Team lead").selectOption({ label: "Alex Agent" });
    await group.getByLabel("Alex Agent").check();
    await group.getByRole("button", { name: "Add group" }).click();
    await expect(page.getByTestId("assignment-groups")).toContainText("Infrastructure");
    await expect(page.getByTestId("assignment-groups")).toContainText("Alex Agent");
  });

  test("priority matrix and SLA policies", async () => {
    await page.goto("/admin/priority");
    const cell = page.getByLabel("Impact Low, urgency High");
    await expect(cell).toHaveValue("P3");
    await cell.selectOption("P2");
    await page.getByRole("button", { name: "Save matrix" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
    const [rule] = await query<{ priority: string }>(
      "select priority from priority_rules where impact = 'LOW' and urgency = 'HIGH'",
    );
    expect(rule!.priority).toBe("P2");
    await cell.selectOption("P3");
    await page.getByRole("button", { name: "Save matrix" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();

    await page.goto("/admin/sla");
    const table = page.getByTestId("sla-policies");
    await expect(table).toContainText("P1 Critical");
    await expect(table.getByRole("row", { name: /P3 Moderate/ })).toContainText("4 business hours");
    await expect(table.getByRole("row", { name: /P3 Moderate/ })).toContainText("3 business days");
    await expect(table.getByRole("row", { name: /P5 Planning/ })).toContainText("best effort");
    await page.screenshot({ path: "test-results/servicedesk-sla.png", fullPage: true });
  });

  test("a repeating holiday and a seasonal period", async () => {
    await page.goto("/admin/calendars");
    await expect(page.getByRole("tab", { name: "Business hours" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabel("Monday start")).toHaveValue("08:00");
    await expect(page.getByLabel("Saturday start")).toBeDisabled();

    const holiday = page.getByRole("form", { name: "Holiday" });
    await holiday.getByLabel("Name", { exact: true }).fill("Thanksgiving");
    await holiday.getByLabel("A weekday every year").check();
    await holiday.getByLabel("Which", { exact: true }).selectOption({ label: "Fourth" });
    await holiday.getByLabel("Weekday", { exact: true }).selectOption({ label: "Thursday" });
    await holiday.getByLabel("of", { exact: true }).selectOption({ label: "November" });
    await holiday.getByRole("button", { name: "Add holiday" }).click();
    await expect(page.getByTestId("holidays")).toContainText("Fourth Thursday of November");
    expect(await query("select 1 from calendar_holidays where name = 'Thanksgiving'")).toHaveLength(2); // this year and next

    const season = page.getByRole("form", { name: "Seasonal period" });
    await season.getByLabel("Name", { exact: true }).fill("Fall harvest");
    await season.getByLabel("From", { exact: true }).fill("2026-09-15");
    await season.getByLabel("To", { exact: true }).fill("2026-11-30");
    await season.getByLabel("Raise impact to").selectOption("HIGH");
    await season.getByLabel("Grain", { exact: true }).check();
    await season.getByRole("button", { name: "Add period" }).click();
    await expect(page.getByTestId("seasons")).toContainText("September 15 – November 30");
    await expect(page.getByTestId("seasons")).toContainText("high for Grain");
    await page.screenshot({ path: "test-results/servicedesk-calendars.png", fullPage: true });

    // Leave the e2e database as it was for other tests.
    await page.getByTestId("seasons").getByRole("button", { name: "Delete" }).click();
    await page.getByTestId("holidays").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByText("No holidays yet.")).toBeVisible();
  });

  test("a shared canned response with a macro", async () => {
    await page.goto("/admin/canned-responses");
    const form = page.getByRole("form", { name: "Canned response" });
    await form.getByLabel("Title").fill("Waiting for you");
    await form.getByLabel("Shortcut").fill("wait");
    await form.getByRole("textbox", { name: "Text" }).fill("Could you send a photo of the error?");
    await form.getByLabel("Macro step").selectOption({ label: "Set status" });
    await form.getByLabel("Status").selectOption({ label: "Pending" });
    await form.getByRole("button", { name: "Add step" }).click();
    await form.getByRole("button", { name: "Add", exact: true }).click();
    const list = page.getByTestId("canned-responses");
    await expect(list).toContainText("Waiting for you");
    await expect(list).toContainText("/wait");
    await expect(list).toContainText("status → Pending");
    await page.screenshot({ path: "test-results/servicedesk-canned.png", fullPage: true });
  });
});
