import { expect, test, type Browser, type Page } from "@playwright/test";
import { query, signInAs } from "./helpers";

/**
 * The AI evaluation (PLAN.md §12.1 J) against the AI stand-in: a Knowledge Manager drafts
 * questions from a book, keeps one, adds one, imports past tickets from CSV, runs the evaluation
 * in the worker and reads the results. AI is turned off at the end.
 */
async function as(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, email);
  await expect(page.getByTestId("welcome")).toBeVisible();
  return page;
}

test.describe.serial("AI evaluation", () => {
  test("a book to evaluate, and AI turned on", async ({ browser }) => {
    const kim = await as(browser, "km@ithub.test");
    await kim.goto("/shelves/infrastructure");
    await kim.getByRole("link", { name: "New book" }).click();
    await kim.getByLabel("Name").fill("Eval handbook");
    await kim.getByRole("button", { name: "Create book" }).click();
    await expect(kim.getByRole("heading", { name: "Eval handbook" })).toBeVisible();
    await kim.getByRole("link", { name: "New page" }).click();
    await kim.getByLabel("Title").fill("Reboot the badge reader");
    await kim.getByRole("button", { name: "Create page" }).click();
    await expect(kim).toHaveURL(/\/edit$/);
    await kim.getByTestId("editor").click();
    await kim.keyboard.type("When the door badge reader freezes, unplug its power brick for ten seconds.");
    await kim.getByRole("button", { name: "Publish" }).click();
    await expect(kim).not.toHaveURL(/\/edit$/);
    await kim.context().close();

    const ada = await as(browser, "admin@ithub.test");
    await ada.goto("/admin/ai");
    await ada.getByLabel("Anthropic API key").fill("sk-e2e-anthropic");
    await ada.getByLabel("Voyage AI API key").fill("voyage-e2e");
    await ada.getByTestId("save-ai-keys").click();
    await expect(ada.getByText("Saved. Leave empty to keep it.").first()).toBeVisible();
    const on = ada.getByTestId("ai-on");
    if (await on.isVisible()) await on.click();
    await expect(ada.getByTestId("ai-status")).toContainText("AI is on");
    // Admins reach it from the Admin area too.
    await expect(
      ada.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "AI evaluation" }),
    ).toHaveAttribute("href", "/reports/evaluation");
    await ada.context().close();

    await expect
      .poll(
        async () =>
          (
            await query<{ n: number }>(
              `select count(*)::int as n from doc_chunks c join pages p on p.id = c.page_id
               where p.title = 'Reboot the badge reader' and c.embedded_at is not null`,
            )
          )[0]!.n,
        { timeout: 60_000 },
      )
      .toBe(1);
  });

  test("a Knowledge Manager builds the set, runs it and reads the results", async ({ browser }) => {
    const kim = await as(browser, "km@ithub.test");
    // From the reports under Documentation in the main menu.
    await kim.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "AI evaluation" }).click();
    await expect(kim.getByRole("heading", { name: "AI evaluation" })).toBeVisible();

    // Draft from the book, then keep the draft.
    await kim.getByLabel("Book").selectOption({ label: "Eval handbook" });
    await kim.getByRole("button", { name: "Draft questions" }).click();
    await expect(kim.getByText(/Drafted \d+ questions? from 1 page\./)).toBeVisible({ timeout: 20_000 });
    const draft = kim.getByTestId("eval-question").first();
    await expect(draft.getByLabel("Page that answers it")).toHaveValue(/reboot-the-badge-reader/);
    await draft.getByRole("button", { name: "Keep" }).click();
    await expect(kim.getByRole("tab", { name: /Kept \(1\)/ })).toBeVisible();

    // One written by hand, naming the page by its title.
    await kim.getByLabel("New question", { exact: true }).fill("The door card reader is stuck, how do I reset it?");
    await kim.getByLabel("New question's page").fill("Reboot the badge reader");
    await kim.getByRole("form", { name: "Add a question" }).getByRole("button", { name: "Add" }).click();
    await expect(kim.getByRole("tab", { name: /Kept \(2\)/ })).toBeVisible();

    // Past tickets, pasted from a spreadsheet; one row is missing its fix.
    await kim
      .getByLabel("Tickets as CSV")
      .fill(
        [
          "title,description,resolution,page,ref",
          "Badge reader frozen,Front door reader won't read cards,Power-cycled the reader,Reboot the badge reader,T-9001",
          "No fix given,Something,,,T-9002",
        ].join("\n"),
      );
    await kim.getByRole("button", { name: "Import tickets" }).click();
    const imported = kim.getByTestId("eval-import-result");
    await expect(imported).toContainText("Imported 1 ticket.");
    await expect(imported).toContainText("Line 3: Needs a title, a description and how it was fixed.");
    await expect(kim.getByTestId("eval-tickets")).toContainText("Badge reader frozen");

    // Run it in the worker; the page polls until it's done.
    await kim.getByTestId("eval-run").click();
    const runs = kim.getByTestId("eval-runs");
    await expect(runs.getByRole("link", { name: "Results" })).toBeVisible({ timeout: 60_000 });
    await expect(runs).toContainText("100%");
    await kim.screenshot({ path: "test-results/ai-evaluation.png", fullPage: true });
    await runs.getByRole("link", { name: "Results" }).click();
    const results = kim.getByTestId("eval-results");
    await expect(results).toContainText("The door card reader is stuck");
    await expect(results).toContainText("Badge reader frozen");
    await kim.context().close();
  });

  test("agents can't open it", async ({ browser }) => {
    const alex = await as(browser, "agent@ithub.test");
    expect((await alex.goto("/reports/evaluation"))?.status()).toBe(404);
    await alex.context().close();
  });

  test.afterAll(async ({ browser }) => {
    const ada = await as(browser, "admin@ithub.test");
    await ada.goto("/admin/ai");
    const off = ada.getByRole("button", { name: "Turn AI off" });
    if (await off.isVisible()) await off.click();
    await expect(ada.getByTestId("ai-status")).toContainText("AI is off");
    await ada.context().close();
  });
});
