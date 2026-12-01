import { expect, test, type Page } from "@playwright/test";
import { E2E_BASE_URL } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * The ticket loop (PLAN.md §10.3.5–10.3.6), with an employee and an agent side by side: the
 * portal form, the queue, the ticket page, replies and notes, Pending, resolving and rating.
 * One sign-in per person for the whole file (sign-in is rate limited).
 */
test.describe.serial("tickets: portal and agent workspace", () => {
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

  test("an employee describes the problem and sends it to IT", async () => {
    await riley.getByRole("link", { name: "Get help" }).click();
    await expect(riley).toHaveURL(/\/portal$/);
    await riley.getByTestId("describe-problem").fill("Monitor flickers at my desk");
    await riley.getByTestId("open-form").click();
    const form = riley.getByRole("form", { name: "Describe your problem to IT" });
    await expect(form.getByLabel("What's wrong?")).toHaveValue("Monitor flickers at my desk");
    await form.getByRole("textbox", { name: "Details" }).fill("It started this morning. I tried another cable.");
    await form.getByLabel("How urgent is it?").selectOption({ label: "It slows me down" });
    await form.getByTestId("create-ticket").click();
    await expect(riley).toHaveURL(/\/tickets\/INC-\d{6}\?created=1$/);
    key = (await riley.getByTestId("ticket-key").innerText()).trim();
    await expect(riley.getByTestId("status")).toHaveText("New");
    // Employees don't see priority, SLA or IT's properties.
    await expect(riley.getByTestId("properties")).toHaveCount(0);
    await expect(riley.getByTestId("priority")).toHaveCount(0);
    await expect(riley.getByTestId("requester-summary")).toBeVisible();
  });

  test("the agent finds it unassigned, takes it, replies, and adds a note the employee can't see", async () => {
    await alex.getByRole("link", { name: "Tickets" }).click();
    await alex.getByTestId("queue-unassigned").click();
    await expect(alex.getByTestId("queue")).toContainText(key);
    await alex.getByRole("link", { name: new RegExp(key) }).click();
    await expect(alex.getByTestId("ticket-title")).toHaveText("Monitor flickers at my desk");
    await expect(alex.getByTestId("sla").getByTestId("sla-response")).toContainText("Response due");

    await alex.getByLabel("Assignee").selectOption({ label: "Alex Agent" });
    await expect(alex.getByTestId("status")).toHaveText("Assigned");
    await alex.getByLabel("Impact").selectOption({ label: "Medium" });
    await expect(alex.getByTestId("priority")).toHaveText("P3");

    const box = alex.getByTestId("reply-box");
    await box.getByRole("textbox", { name: "Reply" }).fill("Thanks. Which monitor model is it?");
    await box.getByTestId("send-reply").click();
    await expect(alex.getByTestId("reply").last()).toContainText("Which monitor model");
    await expect(alex.getByTestId("sla").getByTestId("sla-response")).toContainText("met");

    await box.getByRole("tab", { name: /Internal note/ }).click();
    await box.getByRole("textbox", { name: "Internal note" }).fill("Probably the dock firmware again.");
    await box.getByTestId("send-reply").click();
    await expect(alex.getByTestId("internal-note")).toContainText("dock firmware");

    await alex.getByLabel("Pending on").selectOption("USER");
    await alex.getByRole("button", { name: "Pending", exact: true }).click();
    await expect(alex.getByTestId("status")).toContainText("Pending");
    await expect(alex.getByTestId("sla").getByTestId("sla-resolution")).toContainText("paused");
    await alex.screenshot({ path: "test-results/ticket-agent.png", fullPage: true });
  });

  test("the employee sees the reply (not the note), answers, and it goes back to work", async () => {
    await riley.goto(`/tickets/${key}`);
    await expect(riley.getByTestId("reply")).toContainText("Which monitor model");
    await expect(riley.getByTestId("internal-note")).toHaveCount(0);
    await expect(riley.getByText("dock firmware")).toHaveCount(0);
    await expect(riley.getByTestId("status")).toContainText("Pending");
    await riley.getByRole("textbox", { name: "Reply" }).fill("It's a Dell P2422H.");
    await riley.getByTestId("send-reply").click();
    await expect(riley.getByTestId("status")).toHaveText("In progress");
    await expect(riley.getByTestId("timeline")).toContainText("New");
    await expect(riley.getByTestId("timeline")).toContainText("Pending");
    await riley.screenshot({ path: "test-results/ticket-employee.png", fullPage: true });
    const [t] = await query<{ status: string }>("select status from tickets where number = $1 and type = 'INCIDENT'", [
      Number(key.slice(4)),
    ]);
    expect(t!.status).toBe("IN_PROGRESS");
  });

  test("the agent resolves it with a code; the employee sees how and rates it", async () => {
    await alex.goto(`/tickets/${key}`);
    await alex.getByRole("button", { name: "Resolved", exact: true }).click();
    const resolve = alex.getByRole("form", { name: "Resolve" });
    await resolve.getByLabel("Resolution code").selectOption("Hardware replaced");
    await resolve.getByLabel("Resolution notes").fill("Swapped the dock; the flicker is gone.");
    await resolve.getByRole("button", { name: "Resolved" }).click();
    await expect(alex.getByTestId("status")).toHaveText("Resolved");

    await riley.goto(`/tickets/${key}`);
    await expect(riley.getByTestId("resolution")).toContainText("Swapped the dock");
    await riley.getByRole("button", { name: "5 stars" }).click();
    await expect(riley.getByText("Thanks for rating!")).toBeVisible();
    await riley.goto("/portal");
    await expect(riley.getByTestId("my-tickets")).toContainText(key);
  });

  test("quick-create: a call solved on the phone", async () => {
    await alex.goto("/tickets/new");
    const form = alex.getByRole("form", { name: "New ticket" });
    await form.getByLabel("From").fill("riley");
    await alex.getByRole("option", { name: /Riley Requester/ }).click();
    await expect(form.getByTestId("picked-person")).toContainText("Riley Requester");
    await form.getByLabel("Title").fill("Forgot Wi-Fi password");
    await form.getByLabel("Solved while they were on the phone").check();
    await form.getByLabel("Resolution code").selectOption("Advice given");
    await form.getByLabel("What fixed it").fill("Read out the guest Wi-Fi password.");
    await form.getByTestId("create-ticket").click();
    await expect(alex.getByTestId("status")).toHaveText("Resolved");
    await expect(alex.getByTestId("conversation")).toContainText("via phone");
  });

  test("a major incident shows a banner to everyone, and the queue does bulk changes", async () => {
    await alex.goto("/tickets?queue=all&status=any");
    const row = alex.getByTestId("queue").getByRole("row", { name: new RegExp(key) });
    await row.getByRole("checkbox").check();
    await expect(alex.getByTestId("bulk-bar")).toContainText("1 selected");
    await alex.screenshot({ path: "test-results/ticket-queue.png", fullPage: true });

    await alex.goto("/tickets/new");
    const form = alex.getByRole("form", { name: "New ticket" });
    await form.getByLabel("From").fill("riley");
    await alex.getByRole("option", { name: /Riley Requester/ }).click();
    await form.getByLabel("Title").fill("Email is down for everyone");
    await form.getByLabel("Impact").selectOption("HIGH");
    await form.getByLabel("Urgency").selectOption("HIGH");
    await form.getByTestId("create-ticket").click();
    await expect(alex.getByTestId("priority")).toHaveText("P1");
    await alex.getByLabel("Major incident").check();
    await expect(alex.getByTestId("major-incident-banner")).toContainText("Email is down for everyone");

    await riley.goto("/portal");
    await expect(riley.getByTestId("major-incident-banner")).toContainText("Email is down for everyone");
    // Clear it for the other tests.
    await alex.getByLabel("Major incident").uncheck();
    await expect(alex.getByTestId("major-incident-banner")).toHaveCount(0);
  });
});
