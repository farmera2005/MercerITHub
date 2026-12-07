import { expect, test, type Page } from "@playwright/test";
import { E2E_BASE_URL } from "./env";
import { expectSignedIn, signInAs } from "./helpers";

/**
 * Problems (PLAN.md §13.1 G): an agent raises a problem from incidents picked in the queue, writes
 * the root cause and workaround, moves it to Known error (a KB page, sent to review), sees the
 * workaround on the incidents, and resolves the problem with its incidents.
 */
test.describe.serial("Problems", () => {
  let alex: Page; // agent
  const keys: string[] = [];
  let problemKey = "";
  const stamp = Date.now().toString(36);
  const title = `Label printer at Wapak prints blank labels ${stamp}`;

  test.beforeAll(async ({ browser }) => {
    alex = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await signInAs(alex, "agent@ithub.test");
    await expectSignedIn(alex, "Alex Agent");
    // Riley signs in once, so IT Hub knows the employee the incidents come from.
    const riley = await browser.newContext({ baseURL: E2E_BASE_URL });
    const page = await riley.newPage();
    await signInAs(page, "requester@ithub.test");
    await expectSignedIn(page, "Riley Requester");
    await riley.close();
  });

  test.afterAll(async () => {
    await alex.context().close();
  });

  async function newIncident(t: string): Promise<string> {
    await alex.goto("/tickets/new");
    const form = alex.getByRole("form", { name: "New ticket" });
    const riley = alex.getByRole("option", { name: /Riley Requester/ });
    await expect(async () => {
      await form.getByLabel("From").fill("");
      await form.getByLabel("From").fill("riley");
      await expect(riley).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await riley.click();
    await form.getByLabel("Title").fill(t);
    await form.getByTestId("create-ticket").click();
    await expect(alex.getByTestId("ticket-title")).toHaveText(t);
    return (await alex.getByTestId("ticket-key").innerText()).trim();
  }

  test("an agent raises a problem from incidents picked in the queue", async () => {
    keys.push(await newIncident(title));
    keys.push(await newIncident(`Blank labels from the Wapak printer again ${stamp}`));

    await alex.goto(`/tickets?queue=all&status=any&q=${encodeURIComponent(stamp)}`);
    for (const k of keys)
      await alex
        .getByTestId("queue")
        .getByRole("row", { name: new RegExp(k) })
        .getByRole("checkbox")
        .check();
    await expect(alex.getByTestId("bulk-bar")).toContainText("2 selected");
    await alex.getByTestId("bulk-bar").getByRole("button", { name: "Create problem" }).click();

    await expect(alex).toHaveURL(/\/tickets\/PRB-\d{6}$/);
    problemKey = (await alex.getByTestId("ticket-key").innerText()).trim();
    await expect(alex.getByTestId("ticket-title")).toHaveText(title); // the first incident's
    const incidents = alex.getByTestId("problem-incidents");
    await expect(incidents.getByTestId("problem-incident")).toHaveCount(2);
    for (const k of keys) await expect(incidents).toContainText(k);
  });

  test("root cause and workaround, then Known error makes the KB page", async () => {
    await alex.goto(`/tickets/${problemKey}`);
    const problem = alex.getByTestId("problem");
    await problem.getByLabel("Root cause").fill("The label stock was loaded for thermal-transfer, not direct-thermal.");
    await problem
      .getByLabel("Workaround")
      .fill("Open the printer cover\nSet the media type to direct thermal\nPrint a test label");
    await problem.getByRole("button", { name: "Save" }).click();
    await expect(problem.getByText("Saved.")).toBeVisible();

    await alex.getByTestId("properties").getByRole("button", { name: "Known error", exact: true }).click();
    await expect(alex.getByTestId("status")).toHaveText("Known error", { timeout: 30_000 });
    const page = alex.getByTestId("known-error");
    await expect(page.getByRole("link")).toBeVisible();
    await expect(page).toContainText("Waiting for review"); // an agent's page goes to review (decision 5)
    await alex.screenshot({ path: "test-results/problem-known-error.png", fullPage: true });
  });

  test("the incident shows the problem and its workaround", async () => {
    await alex.goto(`/tickets/${keys[0]}`);
    const callout = alex.getByTestId("caused-by-problem");
    await expect(callout).toContainText(problemKey);
    await expect(callout).toContainText("Set the media type to direct thermal");
    await expect(callout.getByRole("link")).toHaveCount(2); // the problem and its Known error page
  });

  test("resolving the problem resolves its open incidents too", async () => {
    await alex.goto(`/tickets/${problemKey}`);
    await alex.getByTestId("properties").getByRole("button", { name: "Resolved", exact: true }).click();
    const resolve = alex.getByRole("form", { name: "Resolve" });
    await resolve.getByLabel("Resolution notes").fill("Every Wapak printer is set to direct thermal now.");
    await expect(resolve.getByLabel(/Also resolve its 2 open incidents/)).toBeChecked();
    await resolve.getByRole("button", { name: "Resolved" }).click();
    await expect(alex.getByTestId("status")).toHaveText("Resolved");

    await alex.goto(`/tickets/${keys[1]}`);
    await expect(alex.getByTestId("status")).toHaveText("Resolved");
    await expect(alex.getByTestId("resolution")).toContainText("Every Wapak printer is set to direct thermal now.");
  });
});
