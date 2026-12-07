import { expect, test, type Page } from "@playwright/test";
import { E2E_BASE_URL } from "./env";
import { expectSignedIn, signInAs } from "./helpers";

/**
 * Deleting tickets (decision 12d): only Admins can. A deleted ticket goes to Admin → Recycle bin
 * for 30 days, hidden from everyone, and an Admin can restore it from there.
 */
test.describe.serial("Admins delete tickets", () => {
  let ada: Page; // Admin
  let alex: Page; // agent
  let key = "";

  test.beforeAll(async ({ browser }) => {
    ada = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    alex = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await signInAs(ada, "admin@ithub.test");
    await expectSignedIn(ada, "Ada Admin");
    await signInAs(alex, "agent@ithub.test");
    await expectSignedIn(alex, "Alex Agent");
    // Riley signs in once, so IT Hub knows the employee the test tickets come from.
    const riley = await browser.newContext({ baseURL: E2E_BASE_URL });
    const page = await riley.newPage();
    await signInAs(page, "requester@ithub.test");
    await expectSignedIn(page, "Riley Requester");
    await riley.close();
  });

  test.afterAll(async () => {
    await ada.context().close();
    await alex.context().close();
  });

  async function newTicket(page: Page, title: string): Promise<string> {
    await page.goto("/tickets/new");
    const form = page.getByRole("form", { name: "New ticket" });
    // Typed before the page is ready, the search doesn't run: type again until Riley is offered.
    const riley = page.getByRole("option", { name: /Riley Requester/ });
    await expect(async () => {
      await form.getByLabel("From").fill("");
      await form.getByLabel("From").fill("riley");
      await expect(riley).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await riley.click();
    await form.getByLabel("Title").fill(title);
    await form.getByTestId("create-ticket").click();
    await expect(page.getByTestId("ticket-title")).toHaveText(title);
    return (await page.getByTestId("ticket-key").innerText()).trim();
  }

  test("an agent has no Delete; an Admin deletes from the ticket page and it disappears", async () => {
    key = await newTicket(alex, "Test ticket raised by mistake");
    await expect(alex.getByTestId("ticket-key")).toHaveText(key);
    await expect(alex.getByTestId("delete-ticket")).toHaveCount(0);

    await ada.goto(`/tickets/${key}`);
    ada.once("dialog", (d) => {
      expect(d.message()).toContain(`Delete ${key}?`);
      void d.accept();
    });
    await ada.getByTestId("delete-ticket").click();
    await expect(ada).toHaveURL(/\/tickets\?deleted=/);
    await expect(ada.getByTestId("ticket-deleted")).toContainText(`${key} is in the recycle bin`);

    // Gone for everyone else: not in the queue, and its page is a 404.
    await alex.goto(`/tickets?queue=all&status=any&q=${encodeURIComponent("raised by mistake")}`);
    await expect(alex.getByTestId("queue")).not.toContainText(key);
    expect((await alex.goto(`/tickets/${key}`))?.status()).toBe(404);
  });

  test("it waits in the recycle bin, and an Admin restores it", async () => {
    await ada.goto("/admin/recycle-bin");
    const row = ada.getByTestId("deleted-ticket").filter({ hasText: key });
    await expect(row).toContainText("Test ticket raised by mistake");
    await expect(row).toContainText("by Ada Admin");
    await ada.screenshot({ path: "test-results/recycle-bin-tickets.png", fullPage: true });
    await row.getByRole("button", { name: `Restore ${key}` }).click();
    await expect(ada.getByTestId("deleted-ticket").filter({ hasText: key })).toHaveCount(0);

    await alex.goto(`/tickets/${key}`);
    await expect(alex.getByTestId("ticket-title")).toHaveText("Test ticket raised by mistake");
  });

  test("the queue's bulk bar: Delete for Admins only", async () => {
    const other = await newTicket(ada, "Duplicate of the test ticket");
    const search = `/tickets?queue=all&status=any&q=${encodeURIComponent("test ticket")}`;

    await alex.goto(search);
    await alex
      .getByTestId("queue")
      .getByRole("row", { name: new RegExp(key) })
      .getByRole("checkbox")
      .check();
    await expect(alex.getByTestId("bulk-bar")).toContainText("1 selected");
    await expect(alex.getByTestId("bulk-bar").getByRole("button", { name: "Delete" })).toHaveCount(0);

    await ada.goto(search);
    for (const k of [key, other])
      await ada
        .getByTestId("queue")
        .getByRole("row", { name: new RegExp(k) })
        .getByRole("checkbox")
        .check();
    await expect(ada.getByTestId("bulk-bar")).toContainText("2 selected");
    ada.once("dialog", (d) => void d.accept());
    await ada.getByTestId("bulk-bar").getByRole("button", { name: "Delete" }).click();
    await expect(ada.getByText("2 deleted.")).toBeVisible();
    await expect(ada.getByTestId("queue")).not.toContainText(key);
    await expect(ada.getByTestId("queue")).not.toContainText(other);

    await ada.goto("/admin/recycle-bin");
    await expect(ada.getByTestId("deleted-tickets")).toContainText(key);
    await expect(ada.getByTestId("deleted-tickets")).toContainText(other);
  });
});
