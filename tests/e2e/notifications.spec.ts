import { expect, test, type Page } from "@playwright/test";
import { E2E_BASE_URL } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Notifications (PLAN.md §10.3.9): the bell and the notification center, notification settings,
 * and rating a resolved ticket from the email's link (which only picks the stars; sending is a
 * click). One sign-in per person for the whole file.
 */
test.describe.serial("notifications", () => {
  let riley: Page; // employee
  let alex: Page; // agent
  let key = "";

  test.beforeAll(async ({ browser }) => {
    riley = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    alex = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await signInAs(riley, "requester@ithub.test");
    await expectSignedIn(riley, "Riley Requester");
    await signInAs(alex, "agent@ithub.test");
    await expectSignedIn(alex, "Alex Agent");
  });

  test.afterAll(async () => {
    await riley.context().close();
    await alex.context().close();
  });

  test("the bell counts what's new; opening it marks it read", async () => {
    // Start from nothing unread (other specs share the database).
    await riley.goto("/notifications");
    const markAll = riley.getByTestId("mark-all-read");
    if (await markAll.isVisible()) await markAll.click();
    await expect(riley.getByTestId("unread-count")).toHaveCount(0);

    await alex.goto("/tickets/new");
    const form = alex.getByRole("form", { name: "New ticket" });
    await form.getByLabel("From").fill("riley");
    await alex.getByRole("option", { name: /Riley Requester/ }).click();
    await form.getByLabel("Title").fill("Docking station needs a firmware update");
    await form.getByTestId("create-ticket").click();
    key = (await alex.getByTestId("ticket-key").innerText()).trim();

    await riley.goto("/");
    await expect(riley.getByTestId("unread-count")).toHaveText("1");
    await riley.getByTestId("notifications-bell").click();
    await expect(riley).toHaveURL(/\/notifications$/);
    const item = riley.getByTestId("notifications").getByRole("link", { name: new RegExp(`IT logged ${key} for you`) });
    await item.click();
    await expect(riley).toHaveURL(new RegExp(`/tickets/${key}$`));
    await expect(riley.getByTestId("unread-count")).toHaveCount(0);
  });

  test("notification settings: email off for replies, saved", async () => {
    await riley.goto("/notifications/settings");
    // Requesters don't see the settings for working tickets.
    await expect(riley.getByRole("region", { name: "Working tickets" })).toHaveCount(0);
    const email = riley.getByLabel("IT replied on my ticket: email");
    await expect(email).toBeChecked();
    await email.uncheck();
    await riley.getByTestId("save-notification-settings").click();
    await expect(riley.getByText("Saved.")).toBeVisible();
    await riley.reload();
    await expect(riley.getByLabel("IT replied on my ticket: email")).not.toBeChecked();
    await expect(riley.getByLabel("IT replied on my ticket: in IT Hub")).toBeChecked();
  });

  test("rating from the resolved email's link: the stars are picked, sending is a click", async () => {
    await alex.goto(`/tickets/${key}`);
    await alex.getByRole("button", { name: "Resolved", exact: true }).click();
    const resolve = alex.getByRole("form", { name: "Resolve" });
    await resolve.getByLabel("Resolution code").selectOption("Fixed");
    await resolve.getByLabel("Resolution notes").fill("Updated the dock firmware.");
    await resolve.getByRole("button", { name: "Resolved" }).click();
    await expect(alex.getByTestId("status")).toHaveText("Resolved");

    await riley.goto(`/tickets/${key}?rate=4#rate`);
    await expect(riley.getByTestId("rate")).toContainText("You picked 4 stars.");
    const [before] = await query<{ csat_score: number | null }>(
      "select csat_score from tickets where type = 'INCIDENT' and number = $1",
      [Number(key.slice(4))],
    );
    expect(before!.csat_score).toBeNull();
    await riley.getByTestId("send-rating").click();
    await expect(riley.getByTestId("rate")).toContainText("Thanks for rating!");
    const [after] = await query<{ csat_score: number | null }>(
      "select csat_score from tickets where type = 'INCIDENT' and number = $1",
      [Number(key.slice(4))],
    );
    expect(after!.csat_score).toBe(4);
  });
});
