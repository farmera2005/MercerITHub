import { expect, test, type Page } from "@playwright/test";
import { E2E_BASE_URL } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * The service catalog (PLAN.md §10.3.7), acceptance criterion 3: "New employee setup" goes to
 * the manager named on the form, and once approved, IT gets its checklist. Then an Admin adds
 * an item of their own. One sign-in per person for the whole file (sign-in is rate limited).
 */
test.describe.serial("service catalog", () => {
  let riley: Page; // employee asking
  let avery: Page; // the new hire's manager
  let alex: Page; // agent
  let ada: Page; // admin
  let key = "";

  test.beforeAll(async ({ browser }) => {
    const page = async () => (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    [riley, avery, alex, ada] = await Promise.all([page(), page(), page(), page()]);
    // Avery signs in first so the people picker can find them.
    await signInAs(avery, "approver@ithub.test");
    await expectSignedIn(avery, "Avery Approver");
    await signInAs(riley, "requester@ithub.test");
    await expectSignedIn(riley, "Riley Requester");
    await signInAs(alex, "agent@ithub.test");
    await expectSignedIn(alex, "Alex Agent");
    await signInAs(ada, "admin@ithub.test");
    await expectSignedIn(ada, "Ada Admin");
    await query(
      `insert into sites (id, name, office_location_aliases, updated_at)
       values (gen_random_uuid(), 'Celina Elevator', '{}', now()) on conflict (name) do nothing`,
    );
  });

  test.afterAll(async () => {
    for (const p of [riley, avery, alex, ada]) await p.context().close();
  });

  test("an employee asks for a new employee setup, naming the manager", async () => {
    await riley.goto("/portal");
    await riley
      .getByTestId("catalog")
      .getByRole("link", { name: /New employee setup/ })
      .click();
    await expect(riley).toHaveURL(/\/portal\/request\/new-employee$/);
    await expect(riley.getByTestId("approval-note")).toContainText("manager for approval");

    const form = riley.getByRole("form", { name: "New employee setup" });
    await form.getByLabel("Their name").fill("Jo Smith");
    await form.getByLabel("Job title").fill("Grain merchandiser");
    await form.getByLabel("Their manager").fill("avery");
    await riley.getByRole("option", { name: /Avery Approver/ }).click();
    await expect(form.getByTestId("picked-person")).toContainText("Avery Approver");
    await form.getByLabel("Site").selectOption({ label: "Celina Elevator" });
    await form.getByLabel("Start date").fill("2027-01-04");
    // "Which computer" only shows once a computer is needed.
    await expect(form.getByLabel("Which computer")).toHaveCount(0);
    await form.getByLabel("Needs a computer").check();
    await form.getByLabel("Which computer").selectOption("Laptop");
    await form.getByTestId("submit-request").click();

    await expect(riley).toHaveURL(/\/tickets\/REQ-\d{6}\?created=1$/);
    key = (await riley.getByTestId("ticket-key").innerText()).trim();
    await expect(riley.getByTestId("ticket-title")).toHaveText("New employee setup: Jo Smith");
    await expect(riley.getByTestId("status")).toHaveText("Awaiting approval");
    await expect(riley.getByTestId("approvals")).toContainText("Waiting · Avery Approver");
    await expect(riley.getByTestId("conversation")).toContainText("Grain merchandiser");
  });

  test("IT can't approve it in the manager's place", async () => {
    await alex.goto(`/tickets/${key}`);
    await expect(alex.getByTestId("status")).toHaveText("Awaiting approval");
    const properties = alex.getByTestId("properties");
    await expect(properties.getByRole("button", { name: "Approved", exact: true })).toHaveCount(0);
    await expect(properties.getByRole("button", { name: "Rejected", exact: true })).toHaveCount(0);
    await expect(alex.getByTestId("checklist")).toHaveCount(0);
  });

  test("the manager sees it under Approvals and approves it", async () => {
    await avery.goto("/");
    await expect(avery.getByTestId("approval-count")).toHaveText("1");
    await avery.getByRole("link", { name: /Approvals/ }).click();
    await avery
      .getByTestId("pending-approvals")
      .getByRole("link", { name: new RegExp(key) })
      .click();
    await expect(avery.getByTestId("approval-title")).toHaveText("New employee setup: Jo Smith");
    await expect(avery.getByText("Grain merchandiser")).toBeVisible();

    // A rejection needs a reason.
    await avery.getByTestId("decision").getByRole("button", { name: "Reject" }).click();
    await expect(avery.getByTestId("decision")).toContainText("Say why");
    await avery.getByTestId("decision").getByRole("button", { name: "Approve" }).click();
    await expect(avery.getByTestId("approval-state")).toContainText("Approved by Avery Approver");
    await expect(avery.getByTestId("approval-count")).toHaveCount(0);
    await avery.screenshot({ path: "test-results/catalog-approval.png", fullPage: true });
  });

  test("IT gets the checklist, works through it and fulfils the request", async () => {
    await alex.goto(`/tickets/${key}`);
    await expect(alex.getByTestId("status")).toHaveText("Fulfilling");
    const checklist = alex.getByTestId("checklist");
    await expect(checklist.getByRole("checkbox")).toHaveCount(5);
    await expect(checklist).toContainText("Prepare the computer");
    await expect(checklist).not.toContainText("AgVantage");
    await expect(checklist).toContainText("5 to do");
    for (const box of await checklist.getByRole("checkbox").all()) {
      await box.check();
      await expect(box).toBeChecked();
    }
    await expect(checklist).toContainText("all done");
    await alex.screenshot({ path: "test-results/catalog-checklist.png", fullPage: true });

    await alex.getByTestId("properties").getByRole("button", { name: "Fulfilled", exact: true }).click();
    const resolve = alex.getByRole("form", { name: "Resolve" });
    await resolve.getByLabel("Resolution notes").fill("Account, licence and laptop ready for Monday.");
    await resolve.getByRole("button", { name: "Fulfilled" }).click();
    await expect(alex.getByTestId("status")).toHaveText("Fulfilled");

    await riley.goto(`/tickets/${key}`);
    await expect(riley.getByTestId("status")).toHaveText("Fulfilled");
    await expect(riley.getByTestId("approvals")).toContainText("Approved · Avery Approver");
    await expect(riley.getByTestId("resolution")).toContainText("laptop ready for Monday");
  });

  test("an Admin adds a catalog item; it's in Get help straight away", async () => {
    await ada.goto("/admin/catalog");
    await expect(ada.getByTestId("catalog-items")).toContainText("New employee setup");
    await ada.getByRole("link", { name: "Add an item" }).click();
    const form = ada.getByRole("form", { name: "Catalog item" });
    await form.getByLabel("Name", { exact: true }).fill("Mobile phone");
    await expect(form.getByLabel("Web address")).toHaveValue("mobile-phone");
    await form.getByLabel("Description").fill("A company phone, or keep your number on a new one.");

    await form.getByRole("button", { name: "Add a question" }).click();
    await form.getByLabel("Question", { exact: true }).fill("Which phone");
    await expect(form.getByLabel("Key", { exact: true })).toHaveValue("whichPhone");
    await form.getByLabel("Answer", { exact: true }).selectOption({ label: "Pick one" });
    await form.getByLabel("Choices").fill("iPhone\nAndroid");
    await form.getByLabel("Required").check();

    // No approval for this one.
    await form.getByRole("button", { name: "Remove step 1" }).click();
    await form.getByRole("button", { name: "Add a task" }).click();
    await form.getByLabel("Task 1", { exact: true }).fill("Order the phone");
    await form.getByTestId("save-catalog-item").click();
    await expect(ada).toHaveURL(/\/admin\/catalog\/[0-9a-f-]{36}$/);
    await expect(ada.getByRole("heading", { name: "Mobile phone" })).toBeVisible();

    await riley.goto("/portal");
    await riley
      .getByTestId("catalog")
      .getByRole("link", { name: /Mobile phone/ })
      .click();
    await expect(riley.getByTestId("approval-note")).toContainText("as soon as you send it");
    const request = riley.getByRole("form", { name: "Mobile phone" });
    await request.getByTestId("submit-request").click();
    await expect(request).toContainText("Which phone: required");
    await request.getByLabel("Which phone").selectOption("Android");
    await request.getByTestId("submit-request").click();
    await expect(riley.getByTestId("status")).toHaveText("Fulfilling");
    await expect(riley.getByTestId("approvals")).toHaveCount(0);
  });
});
