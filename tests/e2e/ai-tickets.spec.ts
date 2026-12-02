import { expect, test, type Browser, type Page } from "@playwright/test";
import { query, signInAs } from "./helpers";

/**
 * The ticket panel (PLAN.md §12.2) against the AI stand-in: a Knowledge Manager writes a page,
 * an Admin turns AI on, an employee raises a ticket, and the agent sees suggested fields within
 * 15 seconds, accepts one, links the related page, drafts a fix citing it, and drafts a reply
 * into the reply box. AI is turned off at the end.
 */
async function as(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, email);
  await expect(page.getByTestId("welcome")).toBeVisible();
  return page;
}

test.describe.serial("AI on tickets", () => {
  let key = "";
  let createdAt = 0;

  test("a page about Zebra label jams, and AI turned on", async ({ browser }) => {
    const kim = await as(browser, "km@ithub.test");
    await kim.goto("/shelves/infrastructure");
    await kim.getByRole("link", { name: "New book" }).click();
    await kim.getByLabel("Name").fill("Label printers AI");
    await kim.getByRole("button", { name: "Create book" }).click();
    await expect(kim.getByRole("heading", { name: "Label printers AI" })).toBeVisible();
    await kim.getByRole("link", { name: "New page" }).click();
    await kim.getByLabel("Title").fill("Clear a Zebra label jam");
    await kim.getByRole("button", { name: "Create page" }).click();
    await expect(kim).toHaveURL(/\/edit$/);
    await kim.getByTestId("editor").click();
    await kim.keyboard.type("When the Zebra label printer jams, open the cover and pull out the label backing.");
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
    await ada.context().close();

    await expect
      .poll(
        async () =>
          (
            await query<{ n: number }>(
              `select count(*)::int as n from doc_chunks c join pages p on p.id = c.page_id
               where p.title = 'Clear a Zebra label jam' and c.embedded_at is not null`,
            )
          )[0]!.n,
        { timeout: 60_000 },
      )
      .toBe(1);
  });

  test("an employee raises a ticket", async ({ browser }) => {
    const riley = await as(browser, "requester@ithub.test");
    await riley.goto("/portal");
    await riley.getByTestId("describe-problem").fill("Zebra label printer jams");
    await riley.getByTestId("open-form").click();
    const form = riley.getByRole("form", { name: "Describe your problem to IT" });
    await form.getByRole("textbox", { name: "Details" }).fill("The Zebra label printer in the scale house jams.");
    await form.getByLabel("How urgent is it?").selectOption({ label: "It slows me down" });
    await form.getByTestId("create-ticket").click();
    await expect(riley).toHaveURL(/\/tickets\/INC-\d{6}\?created=1$/);
    createdAt = Date.now();
    key = (await riley.getByTestId("ticket-key").innerText()).trim();
    // Employees see no AI panel.
    await expect(riley.getByTestId("ai-panel")).toHaveCount(0);
    await riley.context().close();
  });

  test("the agent sees suggestions within 15 seconds, accepts one, and links the related page", async ({ browser }) => {
    const alex = await as(browser, "agent@ithub.test");
    await alex.goto(`/tickets/${key}`);
    const panel = alex.getByTestId("ai-panel");
    await expect(panel.getByTestId("ai-triage")).toBeVisible({
      timeout: Math.max(1, 15_000 - (Date.now() - createdAt)),
    });
    expect(Date.now() - createdAt).toBeLessThan(15_000);

    await panel.getByRole("button", { name: /^Accept Category:/ }).click();
    await expect(alex.getByTestId("properties").getByLabel("Category", { exact: true })).not.toHaveValue("");
    await expect(panel.getByTestId("ai-triage-field").filter({ hasText: /^Category/ })).toContainText("Set");

    const pages = panel.getByTestId("ai-pages");
    await expect(pages).toContainText("Clear a Zebra label jam");
    await pages.getByRole("button", { name: "Used this" }).first().click();
    await expect(pages).toContainText("Linked");
    await expect(alex.getByRole("link", { name: "Clear a Zebra label jam" }).last()).toBeVisible();
    await alex.context().close();
  });

  test("Draft a fix cites the page; Draft a reply goes into the reply box to edit", async ({ browser }) => {
    const alex = await as(browser, "agent@ithub.test");
    await alex.goto(`/tickets/${key}`);
    const panel = alex.getByTestId("ai-panel");
    await panel.getByTestId("ai-draft-fix").click();
    const fix = panel.getByTestId("ai-fix");
    await expect(fix.getByRole("button", { name: "Helpful", exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(fix.getByTestId("citation").first()).toHaveAttribute(
      "href",
      /\/books\/label-printers-ai\/page\/clear-a-zebra-label-jam#/,
    );
    await fix.getByRole("button", { name: "Helpful", exact: true }).click();

    await panel.getByTestId("ai-draft-reply").click();
    const reply = panel.getByTestId("ai-reply");
    await reply.getByRole("button", { name: "Use in reply" }).click({ timeout: 20_000 });
    const box = alex.getByTestId("reply-box");
    await expect(box.getByRole("textbox", { name: "Reply" })).toContainText("Stand-in reply");
    await alex.screenshot({ path: "test-results/ai-ticket-panel.png", fullPage: true });

    // The fix is kept on the ticket for the next agent.
    await alex.reload();
    await expect(alex.getByTestId("ai-fix").getByTestId("citation").first()).toBeVisible();
    await alex.context().close();
  });

  test("once resolved, the agent drafts a KB article into the suggested book, for review", async ({ browser }) => {
    const alex = await as(browser, "agent@ithub.test");
    await alex.goto(`/tickets/${key}`);
    await expect(alex.getByTestId("kb-draft")).toHaveCount(0); // not resolved yet
    await alex.getByRole("button", { name: "Resolved", exact: true }).click();
    const resolve = alex.getByRole("form", { name: "Resolve" });
    await resolve.getByLabel("Resolution code").selectOption({ index: 1 });
    await resolve.getByLabel("Resolution notes").fill("Opened the cover and pulled out the label backing.");
    await resolve.getByRole("button", { name: "Resolved" }).click();
    await expect(alex.getByTestId("status")).toHaveText("Resolved");

    const kb = alex.getByTestId("kb-draft");
    await expect(kb.getByLabel("Book for the article")).toHaveValue(/.+/);
    await expect(kb.getByLabel("Book for the article").locator("option:checked")).toHaveText(
      "Label printers AI (suggested)",
    );
    await kb.getByRole("button", { name: "Draft KB article" }).click();
    const done = kb.getByTestId("kb-draft-done");
    await expect(done).toBeVisible({ timeout: 30_000 });
    const title = (await done.getByRole("link").innerText()).trim();
    await done.getByRole("link").click();
    await expect(alex).toHaveURL(/\/books\/label-printers-ai\/page\//);
    await expect(alex.getByText("In review").first()).toBeVisible();
    await alex.context().close();

    // A Knowledge Manager reviews it like any other draft (decision 5), and publishes it.
    const kim = await as(browser, "km@ithub.test");
    await kim.goto("/reviews");
    await kim.getByTestId("review-queue").getByRole("link", { name: title }).click();
    await expect(kim.getByText(/AI-generated draft from ticket INC-/).first()).toBeVisible();
    await kim.getByRole("button", { name: "Approve and publish" }).click();
    await expect(kim.getByTestId("page-content")).toContainText("Symptoms");
    await kim.context().close();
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
