import { expect, test, type Page } from "@playwright/test";
import { expectSignedIn, query, signInAs } from "./helpers";

async function newBook(page: Page, name: string) {
  await page.goto("/shelves/runbooks-and-dr");
  await page.getByRole("link", { name: "New book" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Create book" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

async function newPage(page: Page, bookSlug: string, title: string, template?: string) {
  await page.goto(`/books/${bookSlug}/page/new`);
  await page.getByLabel("Title").fill(title);
  if (template) await page.getByLabel("Start from").selectOption({ label: `${template} template` });
  await page.getByRole("button", { name: "Create page" }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await expect(page.getByTestId("editor")).toBeVisible();
}

test.describe.serial("editor", () => {
  test("a knowledge manager writes and publishes a page; anchors, TOC and highlighting render", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await expectSignedIn(page, "Kim Knowledge");
    await newBook(page, "Scale House");
    await newPage(page, "scale-house", "Restart CompuWeigh");

    const ed = page.getByTestId("editor");
    await ed.click();
    await page.getByLabel("Block type").selectOption("h2");
    await page.keyboard.type("Symptoms");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Tickets print blank weights.");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Warning callout" }).click();
    await page.keyboard.type("Only after the last truck.");
    await page.getByRole("button", { name: "Publish" }).click();

    await expect(page).toHaveURL(/\/books\/scale-house\/page\/restart-compuweigh$/);
    const content = page.getByTestId("page-content");
    await expect(content.locator("h2")).toHaveText(/Symptoms/);
    await expect(content.locator("h2")).toHaveAttribute("id", /^b[a-z0-9]{8}$/);
    await expect(content.locator('div[data-callout="warning"]')).toContainText("Only after the last truck.");
    const [rev] = await query<{ state: string; version: number }>(
      "select r.state, r.version from page_revisions r join pages p on p.id = r.page_id where p.slug = 'restart-compuweigh'",
    );
    expect(rev).toMatchObject({ state: "PUBLISHED", version: 1 });
    expect(
      await query("select 1 from page_blocks b join pages p on p.id = b.page_id where p.slug = 'restart-compuweigh'"),
    ).not.toHaveLength(0);
  });

  test("Markdown mode edits keep existing anchors", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await page.goto("/books/scale-house/page/restart-compuweigh");
    const anchor = await page.getByTestId("page-content").locator("h2").getAttribute("id");
    await page.getByRole("link", { name: "Edit" }).click();
    await page.getByRole("tab", { name: "Markdown" }).click();
    const md = page.getByTestId("markdown-editor");
    await expect(md).toHaveValue(/## Symptoms/);
    await md.fill((await md.inputValue()) + "\n\n```bash\nsudo systemctl restart compuweigh\n```\n");
    await expect(page.getByTestId("markdown-preview").locator("pre")).toContainText("systemctl");
    await page.getByLabel("Change summary").fill("Add restart command");
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page).toHaveURL(/restart-compuweigh$/);
    const content = page.getByTestId("page-content");
    await expect(content.locator("h2")).toHaveAttribute("id", anchor!);
    await expect(content.locator("code.language-bash")).toContainText("systemctl");
    await expect(content.locator("code.language-bash .hljs-built_in, code.language-bash span").first()).toBeVisible();
  });

  test("an agent's edit to a published page waits for review; the live version is unchanged", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto("/books/scale-house/page/restart-compuweigh/edit");
    // The last save was in Markdown mode, so the editor opens in it, with the content
    await expect(page.getByTestId("markdown-editor")).toHaveValue(/## Symptoms/);
    await page.getByRole("tab", { name: "Visual" }).click();
    await page.getByTestId("editor").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Agent addition pending review.");
    await expect(page.getByRole("button", { name: "Publish" })).toHaveCount(0);
    await page.getByRole("button", { name: "Submit for review" }).click();
    await expect(page).toHaveURL(/restart-compuweigh$/);
    await expect(page.getByTestId("page-content")).not.toContainText("Agent addition pending review.");
    const states = (
      await query<{ state: string }>(
        "select r.state from page_revisions r join pages p on p.id = r.page_id where p.slug = 'restart-compuweigh' order by version",
      )
    ).map((r) => r.state);
    expect(states).toEqual(["PUBLISHED", "PUBLISHED", "IN_REVIEW"]);
  });

  test("autosave keeps unsaved work and offers to restore it", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await page.goto("/books/scale-house/page/restart-compuweigh/edit");
    await page.getByRole("tab", { name: "Visual" }).click();
    await page.getByTestId("editor").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Typed but never saved.");
    await expect(page.getByTestId("autosave-status")).toHaveText(/Draft autosaved/, { timeout: 20_000 });
    await page.goto("/books/scale-house/page/restart-compuweigh/edit");
    await expect(page.getByTestId("draft-offer")).toBeVisible();
    await page.getByRole("button", { name: "Restore them" }).click();
    await expect(page.getByTestId("editor")).toContainText("Typed but never saved.");
  });

  test("a page from a template, and an include that respects permissions", async ({ page, browser }) => {
    await signInAs(page, "km@ithub.test");
    await newPage(page, "scale-house", "Scale house overview", "System overview");
    await expect(page.getByTestId("editor")).toContainText("Purpose");
    await page.getByTestId("editor").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Include a section of another page" }).click();
    await page.getByTestId("page-picker").getByPlaceholder("Search page titles…").fill("Restart");
    await page.getByTestId("page-picker").getByRole("button", { name: "# Symptoms" }).click();
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page).toHaveURL(/scale-house-overview$/);
    await expect(page.getByTestId("page-content").locator("div.include")).toContainText("Tickets print blank weights.");
    await expect(page.getByTestId("page-content").locator(".doc-include-source")).toContainText("Restart CompuWeigh");

    // Restrict the source page to Admins: an agent sees a placeholder instead of the section
    await page.goto("/books/scale-house/page/restart-compuweigh/permissions");
    await page.getByRole("button", { name: "Restrict to…" }).click();
    await page.getByRole("button", { name: "Save permissions" }).click();
    await expect(page.getByText("Permissions saved.")).toBeVisible();
    const ctx = await browser.newContext();
    const agent = await ctx.newPage();
    await signInAs(agent, "agent@ithub.test");
    await agent.goto("/books/scale-house/page/scale-house-overview");
    await expect(agent.getByTestId("page-content")).toContainText("Included content you don't have access to.");
    await expect(agent.getByTestId("page-content")).not.toContainText("Tickets print blank weights.");
    await ctx.close();
  });

  test("two people editing the same page see a warning", async ({ browser }) => {
    const a = await browser.newContext();
    const b = await browser.newContext();
    const pa = await a.newPage();
    const pb = await b.newPage();
    await signInAs(pa, "km@ithub.test");
    await signInAs(pb, "admin@ithub.test");
    await pa.goto("/books/scale-house/page/scale-house-overview/edit");
    await pb.goto("/books/scale-house/page/scale-house-overview/edit");
    await expect(pb.getByTestId("others-editing")).toContainText("Kim Knowledge");
    await a.close();
    await b.close();
  });
});

test.describe("templates", () => {
  test("knowledge managers create a template and books can default to it", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await page.goto("/templates");
    for (const name of ["Runbook", "How-to", "Vendor profile", "System overview", "Known error"]) {
      await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
    }
    await page.getByRole("link", { name: "New template" }).click();
    await page.getByLabel("Template name").fill("Site visit checklist");
    await page.getByTestId("editor").click();
    await page.getByRole("button", { name: "Checklist" }).click();
    await page.keyboard.type("Check UPS battery");
    await page.getByRole("button", { name: "Save template" }).click();
    await expect(page.getByRole("link", { name: "Site visit checklist" })).toBeVisible();

    await page.goto("/books/scale-house/edit");
    await page.getByLabel("Default template for new pages").selectOption({ label: "Site visit checklist template" });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page).toHaveURL(/\/books\/scale-house$/);
    await page.goto("/books/scale-house/page/new");
    await expect(page.getByLabel("Start from")).toHaveValue(/.+/);
    await page.getByLabel("Title").fill("Celina visit");
    await page.getByRole("button", { name: "Create page" }).click();
    await expect(page.getByTestId("editor")).toContainText("Check UPS battery");
  });

  test("agents can't manage templates", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    expect((await page.goto("/templates"))?.status()).toBe(404);
  });
});
