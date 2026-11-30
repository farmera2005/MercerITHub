import { expect, test, type Browser } from "@playwright/test";
import { expectSignedIn, signInAs } from "./helpers";

/**
 * Phase 1 acceptance criterion 1: an agent signs in with Entra and sees only the shelves their
 * role allows. Through the Entra stand-in, as an Agent, a Requester and a member of a restricted
 * group (Sam Security is in IT-Security); hidden shelves are 404 by direct URL.
 */

async function as(browser: Browser, email: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signInAs(page, email);
  await expect(page.getByTestId("welcome")).toBeVisible();
  return { page, close: () => ctx.close() };
}

test.describe.serial("acceptance: shelf visibility by role and group", () => {
  test("a knowledge manager restricts a new shelf to the IT-Security group", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await expectSignedIn(page, "Kim Knowledge");
    await page.goto("/shelves/new");
    await page.getByLabel("Name").fill("Incident Response");
    await page.getByRole("button", { name: "Create shelf" }).click();
    await expect(page.getByRole("heading", { name: "Incident Response" })).toBeVisible();

    await page.goto("/shelves/incident-response/permissions");
    await page.getByRole("button", { name: "Restrict to…" }).click();
    await page.getByLabel("Knowledge Manager view").check();
    await page.getByLabel("Add a group").selectOption({ label: "IT-Security" });
    await page.getByRole("button", { name: "Save permissions" }).click();
    await expect(page.getByText("Permissions saved.")).toBeVisible();
    await expect(page.getByTestId("effective-access")).toContainText("IT-Security");
  });

  test("each person sees exactly the shelves their roles and groups allow", async ({ browser }) => {
    const shelfNames = async (page: import("@playwright/test").Page) => {
      await page.goto("/shelves");
      return (await page.getByTestId("shelf-list").locator("li").allInnerTexts()).map((t) => t.split("\n")[0]!.trim());
    };

    const sam = await as(browser, "secagent@ithub.test");
    expect(await shelfNames(sam.page)).toContain("Incident Response");
    expect((await sam.page.goto("/shelves/incident-response"))?.status()).toBe(200);
    await sam.close();

    const agent = await as(browser, "agent@ithub.test");
    const agentShelves = await shelfNames(agent.page);
    expect(agentShelves).not.toContain("Incident Response");
    expect(agentShelves).toEqual(expect.arrayContaining(["Infrastructure", "Network", "Security", "Employee Help"]));
    expect((await agent.page.goto("/shelves/incident-response"))?.status()).toBe(404);
    await agent.close();

    const requester = await as(browser, "requester@ithub.test");
    expect(await shelfNames(requester.page)).toEqual(["Employee Help"]);
    expect((await requester.page.goto("/shelves/incident-response"))?.status()).toBe(404);
    expect((await requester.page.goto("/shelves/security"))?.status()).toBe(404);
    await requester.close();
  });
});
