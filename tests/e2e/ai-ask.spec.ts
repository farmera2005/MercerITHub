import { expect, test, type Browser, type Page } from "@playwright/test";
import { query, signInAs } from "./helpers";

/**
 * Ask the docs (PLAN.md §12.2) against the AI stand-in, and Phase 3 acceptance criterion 1:
 * answers cite only pages the person can see. A Knowledge Manager writes two pages, one restricted
 * to the IT-Security group; an Admin turns AI on, which indexes them. AI is turned off at the end.
 */
async function as(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, email);
  await expect(page.getByTestId("welcome")).toBeVisible();
  return page;
}

async function writePage(page: Page, title: string, text: string) {
  await page.goto("/books/scale-house-ai");
  await page.getByRole("link", { name: "New page" }).click();
  await page.getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Create page" }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await page.getByTestId("editor").click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page).not.toHaveURL(/\/edit$/);
}

async function askOnSearchPage(page: Page, question: string) {
  await page.goto(`/search?q=${encodeURIComponent(question)}&ask=1`);
  const turn = page.getByTestId("ask-turn").last();
  await expect(turn.getByText("AI-generated from the docs").or(turn.getByTestId("ask-error"))).toBeVisible({
    timeout: 20_000,
  });
  return turn;
}

test.describe.serial("Ask the docs", () => {
  test("a Knowledge Manager writes two pages, one for IT-Security only; an Admin turns AI on", async ({ browser }) => {
    const kim = await as(browser, "km@ithub.test");
    await kim.goto("/shelves/infrastructure");
    await kim.getByRole("link", { name: "New book" }).click();
    await kim.getByLabel("Name").fill("Scale house AI");
    await kim.getByRole("button", { name: "Create book" }).click();
    await expect(kim.getByRole("heading", { name: "Scale house AI" })).toBeVisible();
    await writePage(kim, "Restart the scale indicator", "Hold the zero key for five seconds to restart the indicator.");
    await writePage(kim, "Firewall jump host", "FortiGate admin access goes through the jump host JH-07.");
    await kim.goto("/books/scale-house-ai/page/firewall-jump-host/permissions");
    await kim.getByRole("button", { name: "Restrict to…" }).click();
    await kim.getByLabel("Knowledge Manager view").check();
    await kim.getByLabel("Add a group").selectOption({ label: "IT-Security" });
    await kim.getByRole("button", { name: "Save permissions" }).click();
    await expect(kim.getByText("Permissions saved.")).toBeVisible();
    await kim.context().close();

    const ada = await as(browser, "admin@ithub.test");
    await ada.goto("/admin/ai");
    await ada.getByLabel("Anthropic API key").fill("sk-e2e-anthropic");
    await ada.getByLabel("Voyage AI API key").fill("voyage-e2e");
    await ada.getByTestId("save-ai-keys").click();
    await expect(ada.getByText("Saved. Leave empty to keep it.").first()).toBeVisible();
    await ada.getByTestId("ai-on").click();
    await expect(ada.getByTestId("ai-status")).toContainText("AI is on");
    await ada.context().close();

    // Turning AI on indexes the docs in the worker.
    await expect
      .poll(
        async () =>
          (
            await query<{ n: number }>(
              `select count(*)::int as n from doc_chunks c join pages p on p.id = c.page_id
               where p.title in ('Restart the scale indicator', 'Firewall jump host') and c.embedded_at is not null`,
            )
          )[0]!.n,
        { timeout: 60_000 },
      )
      .toBe(2);
  });

  test("an agent asks on the search page and follows the citation to the paragraph", async ({ browser }) => {
    const alex = await as(browser, "agent@ithub.test");
    const turn = await askOnSearchPage(alex, "How do I restart the scale indicator?");
    await expect(turn.getByTestId("ask-answer")).toContainText("Hold the zero key");
    const cite = turn.getByTestId("ask-citation").first();
    await expect(cite).toHaveAttribute("href", /\/books\/scale-house-ai\/page\/restart-the-scale-indicator#/);
    await alex.screenshot({ path: "test-results/ai-ask.png", fullPage: true });
    await turn.getByRole("button", { name: "Helpful", exact: true }).click();
    await cite.click();
    await expect(alex).toHaveURL(/\/page\/restart-the-scale-indicator#/);
    await expect(alex.getByTestId("page-title")).toHaveText("Restart the scale indicator");
    await alex.context().close();
  });

  test("answers cite only pages the person can see (acceptance criterion 1)", async ({ browser }) => {
    const question = "How do I get FortiGate admin access through the jump host?";
    const alex = await as(browser, "agent@ithub.test"); // not in IT-Security
    const alexTurn = await askOnSearchPage(alex, question);
    await expect(alexTurn.locator('a[href*="firewall-jump-host"]')).toHaveCount(0);
    await expect(alexTurn).not.toContainText("JH-07");
    await alex.context().close();

    const sam = await as(browser, "secagent@ithub.test"); // in IT-Security
    const samTurn = await askOnSearchPage(sam, question);
    await expect(samTurn.getByTestId("ask-citation").first()).toHaveAttribute("href", /firewall-jump-host#/);
    await sam.context().close();
  });

  test("requesters get no Ask, in search or in quick search; IT staff get it in quick search", async ({ browser }) => {
    const riley = await as(browser, "requester@ithub.test");
    await riley.goto("/search?q=restart%20the%20scale%20indicator&ask=1");
    await expect(riley.getByTestId("ask-panel")).toHaveCount(0);
    await riley.keyboard.press("Control+k");
    await riley.getByRole("combobox", { name: "Search docs" }).fill("scale indicator");
    await expect(riley.getByTestId("quick-search-ask")).toHaveCount(0);
    await riley.context().close();

    const alex = await as(browser, "agent@ithub.test");
    await alex.keyboard.press("Control+k");
    await alex.getByRole("combobox", { name: "Search docs" }).fill("restart the scale indicator");
    await alex.getByTestId("quick-search-ask").click();
    await expect(alex).toHaveURL(/\/search\?q=restart.*&ask=1/);
    await expect(alex.getByTestId("ask-answer")).toContainText("Hold the zero key", { timeout: 20_000 });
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
