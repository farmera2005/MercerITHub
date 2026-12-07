import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_BASE_URL } from "./env";
import { expectSignedIn, signInAs } from "./helpers";

/** "YYYY-MM-DD" n days after `date`. */
const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

/**
 * Changes (PLAN.md §13.1 H–J): an Admin picks the change approval group and adds a blocking
 * blackout window and a Standard change. An agent raises a Normal change that runs into the
 * blackout, moves its window, and sends it for approval; a member of the group approves it, which
 * schedules it, and it shows on the calendar. A Standard change goes straight to Scheduled.
 */
test.describe.serial("Changes", () => {
  let ada: Page; // admin
  let alex: Page; // agent: raises and implements
  let sam: Page; // agent in IT-Security, the change approval group
  const stamp = Date.now().toString(36);
  const blackout = `Year-end close ${stamp}`;
  const template = `Restart the print spooler ${stamp}`;
  const title = `Move the Celina file share to the new NAS ${stamp}`;
  let key = "";
  // A Monday about a month out; everything happens in its week (Sunday to Saturday).
  let monday = addDays(new Date().toISOString().slice(0, 10), 28);
  while (new Date(`${monday}T12:00:00Z`).getUTCDay() !== 1) monday = addDays(monday, 1);
  const tuesday = addDays(monday, 1);
  const wednesday = addDays(monday, 2);
  const thursday = addDays(monday, 3);

  async function as(browser: Browser, email: string, name: string) {
    const page = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await signInAs(page, email);
    await expectSignedIn(page, name);
    return page;
  }

  test.beforeAll(async ({ browser }) => {
    ada = await as(browser, "admin@ithub.test", "Ada Admin");
    alex = await as(browser, "agent@ithub.test", "Alex Agent");
    sam = await as(browser, "secagent@ithub.test", "Sam Security");
  });

  test.afterAll(async () => {
    for (const p of [ada, alex, sam]) await p.context().close();
  });

  test("an Admin picks the approval group, adds a blackout window and a Standard change", async () => {
    await ada.goto("/admin/changes");
    const settings = ada.getByRole("form", { name: "Change settings" });
    const group = settings.getByLabel("Change approval group");
    await group.selectOption((await group.locator("option", { hasText: "IT-Security" }).getAttribute("value"))!);
    await settings.getByRole("button", { name: "Save" }).click();
    await expect(settings.getByText("Saved.")).toBeVisible();

    await ada.getByRole("button", { name: "Blackout window" }).click();
    const bw = ada.getByRole("form", { name: "Blackout window" });
    await bw.getByLabel("Name").fill(blackout);
    await bw.getByLabel("Starts").fill(`${wednesday}T00:00`);
    await bw.getByLabel("Ends").fill(`${thursday}T23:59`);
    await bw.getByLabel("Why (optional)").fill("Finance closes the books.");
    await bw.getByLabel("Block").check();
    await bw.getByRole("button", { name: "Save" }).click();
    await expect(bw).toHaveCount(0);
    await expect(ada.getByTestId("blackouts")).toContainText(blackout);

    await ada.getByRole("button", { name: "Standard change" }).click();
    const st = ada.getByRole("form", { name: "Standard change" });
    await st.getByLabel("Name").fill(template);
    await st.getByLabel("Change title").fill("Restart the print spooler");
    await st.getByLabel("Why it's needed").fill("Print jobs are stuck in the queue.");
    await st.getByLabel("Implementation plan").fill("Restart the Print Spooler service on the print server.");
    await st.getByLabel("Backout plan").fill("Nothing to undo: the service comes back on its own.");
    await st.getByLabel("Checklist").fill("Tell the site lead\nRestart the spooler\nPrint a test page");
    await st.getByRole("button", { name: "Save" }).click();
    await expect(st).toHaveCount(0);
    await expect(ada.getByTestId("standard-templates")).toContainText(template);
  });

  test("an agent raises a Normal change; the blackout window blocks its first window", async () => {
    await alex.goto("/changes/new");
    const form = alex.getByRole("form", { name: "New change" });
    await form.getByLabel("Title").fill(title);
    await form.getByLabel("Why it's needed").fill("The old NAS is out of support and nearly full.");
    for (const select of await form.getByTestId("risk").locator("select").all())
      await select.selectOption({ index: 1 }); // the first answer: no points
    await expect(form.getByTestId("risk-level")).toContainText("Risk: Low");
    await form.getByLabel("Impact").fill("Celina can't reach the S: drive for about an hour.");
    await form.getByLabel("Implementation plan").fill("Copy the share, switch the DFS target, check access.");
    await form.getByLabel("Test plan").fill("Open a file from the S: drive at Celina.");
    await form.getByLabel("Backout plan").fill("Point the DFS target back at the old NAS.");
    await form.getByLabel("Starts").fill(`${wednesday}T22:00`);
    await form.getByLabel("Ends").fill(`${wednesday}T23:00`);
    await form.getByTestId("save-change").click();

    await expect(alex).toHaveURL(/\/tickets\/CHG-\d{6}$/);
    key = (await alex.getByTestId("ticket-key").innerText()).trim();
    await expect(alex.getByTestId("ticket-title")).toHaveText(title);
    await expect(alex.getByTestId("change-type")).toHaveText("Normal change");
    await expect(alex.getByTestId("change-risk")).toContainText("Low risk");
    await expect(alex.getByTestId("change-conflicts")).toContainText(blackout);
    await expect(alex.getByTestId("change-conflicts")).toContainText("No Normal or Standard change may be scheduled");

    // It can't go for approval in a blocking blackout window.
    const properties = alex.getByTestId("properties");
    await properties.getByRole("button", { name: "Send for approval" }).click();
    await expect(properties.getByRole("alert")).toContainText(blackout);
    await expect(alex.getByTestId("status")).not.toHaveText("Awaiting approval");
  });

  test("the agent moves the window and sends it for approval", async () => {
    await alex.getByTestId("change").getByRole("link", { name: "Edit" }).click();
    const form = alex.getByRole("form", { name: "Edit change" });
    await form.getByLabel("Starts").fill(`${tuesday}T22:00`);
    await form.getByLabel("Ends").fill(`${tuesday}T23:00`);
    await form.getByTestId("save-change").click();
    await expect(alex).toHaveURL(new RegExp(`/tickets/${key}$`));
    await expect(alex.getByTestId("change-conflicts")).toHaveCount(0);

    await alex.getByTestId("properties").getByRole("button", { name: "Send for approval" }).click();
    await expect(alex.getByTestId("status")).toHaveText("Awaiting approval");
    await expect(alex.getByTestId("change").getByRole("link", { name: "Edit" })).toHaveCount(0);
  });

  test("a member of the approval group approves it, which schedules it", async () => {
    await sam.goto("/approvals");
    await sam.getByTestId("pending-approvals").getByRole("link", { name: title }).click();
    await expect(sam.getByTestId("approval-title")).toHaveText(title);
    await expect(sam.getByTestId("approval-change")).toContainText("Point the DFS target back at the old NAS.");
    await expect(sam.getByTestId("approval-risk")).toContainText("Low");
    await sam.getByTestId("decision").getByLabel("Comment").fill("Fine for Tuesday night.");
    await sam.getByTestId("decision").getByRole("button", { name: "Approve" }).click();
    await expect(sam.getByTestId("approval-state")).toContainText("Approved by Sam Security");

    await alex.reload();
    await expect(alex.getByTestId("status")).toHaveText("Scheduled");
    await expect(alex.getByTestId("properties").getByRole("button", { name: "Start implementing" })).toBeVisible();
  });

  test("the calendar shows the change and the blackout window", async () => {
    await alex.getByRole("link", { name: "Changes", exact: true }).click();
    await expect(alex).toHaveURL(/\/changes/);
    await alex.goto(`/changes?view=week&date=${monday}`);
    const tue = alex.locator(`[data-testid="calendar-day"][data-date="${tuesday}"]`);
    await expect(tue.getByTestId("calendar-change")).toContainText(key);
    const wed = alex.locator(`[data-testid="calendar-day"][data-date="${wednesday}"]`);
    await expect(wed.getByTestId("calendar-blackout")).toContainText(blackout);
    await expect(alex.getByTestId("calendar-list")).toContainText(title);
  });

  test("a Standard change needs no approval: straight to Scheduled", async () => {
    await alex.goto("/changes/new");
    const form = alex.getByRole("form", { name: "New change" });
    await form.getByRole("radio", { name: /^Standard/ }).check();
    await form.getByLabel("Standard change").selectOption({ label: template });
    await expect(form.getByLabel("Title")).toHaveValue("Restart the print spooler");
    await expect(form.getByTestId("risk")).toHaveCount(0);
    await form.getByLabel("Starts").fill(`${monday}T20:00`);
    await form.getByLabel("Ends").fill(`${monday}T20:30`);
    await form.getByTestId("save-change").click();

    await expect(alex).toHaveURL(/\/tickets\/CHG-\d{6}$/);
    await expect(alex.getByTestId("change-type")).toHaveText("Standard change");
    await expect(alex.getByTestId("checklist")).toContainText("Restart the spooler");
    await alex.getByTestId("properties").getByRole("button", { name: "Schedule" }).click();
    await expect(alex.getByTestId("status")).toHaveText("Scheduled");
  });
});
