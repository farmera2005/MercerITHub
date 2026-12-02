import { expect, test } from "@playwright/test";
import { expectSignedIn, query, signInAs } from "./helpers";

test.describe("docs structure and navigation", () => {
  test("requesters see only Employee Help; agents see every seed shelf", async ({ page, browser }) => {
    await signInAs(page, "requester@ithub.test");
    await expectSignedIn(page, "Riley Requester");
    await page.goto("/shelves");
    await expect(page.getByTestId("shelf-list").locator("li")).toHaveText([/Employee Help/]);
    expect((await page.goto("/shelves/security"))?.status()).toBe(404);

    const ctx = await browser.newContext();
    const agentPage = await ctx.newPage();
    await signInAs(agentPage, "agent@ithub.test");
    await agentPage.goto("/shelves");
    const shelves = agentPage.getByTestId("shelf-list").locator("li");
    for (const name of [
      "Infrastructure",
      "Network",
      "Applications",
      "Security",
      "Runbooks & DR",
      "Vendors & Contracts",
      "Employee Help",
    ]) {
      await expect(shelves.filter({ hasText: name }).first()).toBeVisible();
    }
    await ctx.close();
  });

  test("an agent builds a book with a chapter and pages, sorts it, and old links redirect", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await expectSignedIn(page, "Alex Agent");
    await page.goto("/shelves/network");
    await page.getByRole("link", { name: "New book" }).click();
    await page.getByLabel("Name").fill("Branch Firewalls");
    await page.getByLabel("Description").fill("FortiGate configs per site");
    await page.getByRole("button", { name: "Create book" }).click();
    await expect(page.getByRole("heading", { name: "Branch Firewalls" })).toBeVisible();

    await page.getByRole("link", { name: "New chapter" }).click();
    await page.getByLabel("Name").fill("Celina");
    await page.getByRole("button", { name: "Create chapter" }).click();
    await expect(page.getByRole("heading", { name: "Celina" })).toBeVisible();

    await page.getByRole("link", { name: "New page" }).click();
    await page.getByLabel("Title").fill("WAN failover");
    await page.getByRole("button", { name: "Create page" }).click();
    await expect(page).toHaveURL(/\/books\/branch-firewalls\/page\/wan-failover\/edit$/); // new pages open in the editor
    await page.goto("/books/branch-firewalls/page/wan-failover");
    await expect(page.getByTestId("page-title")).toHaveText("WAN failover");

    await page.goto("/books/branch-firewalls/page/new");
    await page.getByLabel("Title").fill("Overview");
    await page.getByRole("button", { name: "Create page" }).click();
    await expect(page).toHaveURL(/\/page\/overview\/edit$/);

    // Sort: move "Overview" to the top using the keyboard-accessible buttons
    await page.goto("/books/branch-firewalls/sort");
    await page.getByRole("button", { name: "Move Overview up" }).click();
    await page.getByRole("button", { name: "Move Overview up" }).click();
    await page.getByRole("button", { name: "Save order" }).click();
    await expect(page.getByText("Order saved.")).toBeVisible();
    await page.goto("/books/branch-firewalls");
    await expect(page.getByTestId("book-contents").locator(":scope > li").first()).toContainText("Overview");

    // Rename the chapter; the old URL redirects
    await page.goto("/books/branch-firewalls/chapter/celina/edit");
    await page.getByLabel("Name").fill("Celina HQ");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Celina HQ" })).toBeVisible();
    await page.goto("/books/branch-firewalls/chapter/celina");
    await expect(page).toHaveURL(/\/chapter\/celina-hq$/);
  });

  test("favorites and recently viewed show on the home page", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto("/shelves/runbooks-and-dr");
    await page.getByRole("button", { name: "Add to favorites" }).click();
    await expect(page.getByRole("button", { name: "Remove from favorites" })).toBeVisible();
    await page.goto("/books/branch-firewalls/page/overview");
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Runbooks & DR" })).toBeVisible();
    await expect(page.getByTestId("recently-viewed")).toContainText("Overview");
  });

  test("a long title is cut short on the home page; its date stays inside the card", async ({ page }) => {
    const title =
      "The trust relationship between this workstation and the primary domain failed after the scale house PC was re-imaged";
    await page.setViewportSize({ width: 1320, height: 900 });
    await signInAs(page, "km@ithub.test");
    await page.goto("/shelves/infrastructure");
    await page.getByRole("link", { name: "New book" }).click();
    await page.getByLabel("Name").fill("Workstation fixes");
    await page.getByRole("button", { name: "Create book" }).click();
    await expect(page.getByRole("heading", { name: "Workstation fixes" })).toBeVisible();
    await page.getByRole("link", { name: "New page" }).click();
    await page.getByLabel("Title").fill(title);
    await page.getByRole("button", { name: "Create page" }).click();
    await expect(page).toHaveURL(/\/edit$/);
    await page.getByTestId("editor").click();
    await page.keyboard.type("Rejoin the domain, then restart.");
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page).not.toHaveURL(/\/edit$/);

    await page.goto("/");
    const list = page.getByTestId("recently-updated");
    const row = list.locator("li").filter({ has: page.getByRole("link", { name: title }) });
    const card = (await list.boundingBox())!;
    const date = (await row.locator("span").boundingBox())!;
    expect(date.x + date.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
    await expect(row.getByRole("link")).toHaveAttribute("title", title); // the whole title on hover
    await page.screenshot({ path: "test-results/home-long-title.png" });
  });

  test("restricting a page hides it from agents; admins keep access", async ({ page, browser }) => {
    await signInAs(page, "admin@ithub.test");
    await page.goto("/books/branch-firewalls/page/wan-failover/permissions");
    await page.getByRole("button", { name: "Restrict to…" }).click();
    await page.getByRole("button", { name: "Save permissions" }).click();
    await expect(page.getByText("Permissions saved.")).toBeVisible();
    await expect(page.getByTestId("effective-access")).toHaveText(/Admin: view, create, update, delete/);

    const ctx = await browser.newContext();
    const agentPage = await ctx.newPage();
    await signInAs(agentPage, "agent@ithub.test");
    expect((await agentPage.goto("/books/branch-firewalls/page/wan-failover"))?.status()).toBe(404);
    await agentPage.goto("/books/branch-firewalls");
    await expect(agentPage.getByTestId("book-contents")).not.toContainText("WAN failover");
    await ctx.close();
  });

  test("a knowledge manager deletes a book; an admin restores it from the recycle bin", async ({ page, browser }) => {
    const km = await browser.newContext();
    const kmPage = await km.newPage();
    await signInAs(kmPage, "km@ithub.test");
    await kmPage.goto("/books/branch-firewalls");
    kmPage.once("dialog", (d) => d.accept());
    await kmPage.getByRole("button", { name: "Delete" }).click();
    await expect(kmPage).toHaveURL(/\/shelves\/network$/);
    expect((await kmPage.goto("/books/branch-firewalls"))?.status()).toBe(404);
    await km.close();

    await signInAs(page, "admin@ithub.test");
    await page.goto("/admin/recycle-bin");
    const row = page.getByRole("row", { name: /Branch Firewalls/ });
    await row.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByText("The recycle bin is empty.")).toBeVisible();
    await page.goto("/books/branch-firewalls");
    await expect(page.getByRole("heading", { name: "Branch Firewalls" })).toBeVisible();
    expect(await query("select 1 from audit_events where action in ('book.delete','book.restore')")).toHaveLength(2);
  });

  test("a chapter moves to another book from its edit page", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await expectSignedIn(page, "Kim Knowledge");
    for (const name of ["Move Source", "Move Target"]) {
      await page.goto("/shelves/network");
      await page.getByRole("link", { name: "New book" }).click();
      await page.getByLabel("Name").fill(name);
      await page.getByRole("button", { name: "Create book" }).click();
      await expect(page.getByRole("heading", { name })).toBeVisible();
    }
    await page.goto("/books/move-source/chapter/new");
    await page.getByLabel("Name").fill("Portable");
    await page.getByRole("button", { name: "Create chapter" }).click();
    await expect(page.getByRole("heading", { name: "Portable" })).toBeVisible();

    await page.goto("/books/move-source/chapter/portable/edit");
    await page.getByLabel("Book", { exact: true }).selectOption({ label: "Move Target" });
    await page.getByRole("button", { name: "Move chapter" }).click();
    await expect(page).toHaveURL(/\/books\/move-target\/chapter\/portable$/);
  });
});
