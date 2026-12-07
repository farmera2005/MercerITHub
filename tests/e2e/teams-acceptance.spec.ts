import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_BASE_URL, TEAMS_PORT } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Phase 4 acceptance 1 (PLAN.md §13.4): an employee opens and tracks a ticket entirely in Teams,
 * through the Teams stand-in. Riley sends `/new` and a description, sees a help article, confirms
 * the card; Alex (in the browser) picks it up and replies; Riley's card updates in place and the
 * reply arrives; `/mytickets` and the tab list the ticket; Alex resolves it, and Riley confirms the
 * fix and rates it from the card. (Acceptance 2 is teams-approvals.spec.ts.)
 */
const TEAMS = `http://localhost:${TEAMS_PORT}`;
const BOT_APP_ID = "b0b0b0b0-0000-4000-8000-000000000001";
const RILEY = "requester@ithub.test";
const CARD = "application/vnd.microsoft.card.adaptive";

type Element = Record<string, unknown>;
type Activity = { text?: string; attachments?: Array<{ contentType: string; content: Element }> };
type Sent = { id: string; versions: Activity[] };
type Answer = { status: number; body: { value?: unknown }; messageId?: string };

async function control<T = Answer>(path: string, body: object = {}): Promise<T> {
  const res = await fetch(`${TEAMS}/_test/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.ok, `stand-in ${path}`).toBe(true);
  return (await res.json()) as T;
}
const sent = async (): Promise<Sent[]> =>
  (await (await fetch(`${TEAMS}/_test/sent?user=${encodeURIComponent(RILEY)}`)).json()) as Sent[];

/** A message's text as Teams shows it: a card's text blocks, facts and filled-in inputs, or the plain text. */
function read(a: Activity | undefined): string {
  const card = a?.attachments?.find((x) => x.contentType === CARD)?.content;
  if (!card) return a?.text ?? "";
  const lines: string[] = [];
  const visit = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(visit);
    if (!x || typeof x !== "object") return;
    const el = x as Element;
    if (el.type === "TextBlock") lines.push(String(el.text));
    if (el.type === "FactSet")
      for (const f of el.facts as Array<{ title: string; value: string }>) lines.push(`${f.title}: ${f.value}`);
    if (String(el.type).startsWith("Input.") && el.value) lines.push(String(el.value));
    for (const k of ["body", "actions", "items", "columns", "card"]) visit(el[k]);
  };
  visit(card);
  return lines.join("\n").replace(/\\([\\`*_[\]()#>~|!])/g, "$1");
}
const cardText = (value: unknown) => read({ attachments: [{ contentType: CARD, content: value as Element }] });

/** Waits for the bot's message (newest first) whose latest version matches, and returns it. */
async function waitFor(match: (text: string) => boolean): Promise<Sent> {
  let found: Sent | undefined;
  await expect
    .poll(
      async () => {
        found = (await sent()).reverse().find((m) => match(read(m.versions.at(-1))));
        return !!found;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return found!;
}
const latestOf = async (id: string) => read((await sent()).find((m) => m.id === id)?.versions.at(-1));

test.describe.serial("Phase 4 acceptance 1: a ticket entirely in Teams", () => {
  let alex: Page;
  const stamp = Date.now().toString(36);
  const article = `Docking station doesn't charge the laptop ${stamp}`;
  const title = `Dock stopped charging my laptop ${stamp}`;
  let key = "";
  let cardId = "";

  async function as(browser: Browser, email: string, name: string) {
    const page = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await signInAs(page, email);
    await expectSignedIn(page, name);
    return page;
  }

  test.beforeAll(async ({ browser }) => {
    await control("reset");
    // A help article everyone may read.
    const kim = await as(browser, "km@ithub.test", "Kim Knowledge");
    await kim.goto("/shelves/employee-help");
    await kim.getByRole("link", { name: "New book" }).click();
    await kim.getByLabel("Name").fill(`Laptops ${stamp}`);
    await kim.getByRole("button", { name: "Create book" }).click();
    await expect(kim.getByRole("heading", { name: `Laptops ${stamp}` })).toBeVisible();
    await kim.goto(`/books/laptops-${stamp}/page/new`);
    await kim.getByLabel("Title").fill(article);
    await kim.getByRole("button", { name: "Create page" }).click();
    await expect(kim).toHaveURL(/\/edit$/);
    await kim.getByTestId("editor").click();
    await kim.keyboard.type(
      "If the dock stopped charging your laptop, unplug the dock's power for ten seconds, then plug the laptop in again.",
    );
    await kim.getByRole("button", { name: "Publish" }).click();
    await expect(kim).not.toHaveURL(/\/edit$/);
    await kim.context().close();

    // Teams on, with the stand-in's bot; the app installed for Riley.
    const ada = await as(browser, "admin@ithub.test", "Ada Admin");
    await ada.goto("/admin/teams");
    const bot = ada.getByRole("form", { name: "Teams bot" });
    await bot.getByLabel("Bot app ID").fill(BOT_APP_ID);
    await bot.getByLabel("Client secret").fill("teams-dev-secret");
    await bot.getByRole("button", { name: "Save and check" }).click();
    await expect(ada.getByTestId("teams-state")).toHaveText("On");
    await ada.context().close();
    await expect
      .poll(async () => (await control<{ install: { status: number } }>("install", { user: RILEY })).install.status, {
        timeout: 15_000,
      })
      .toBe(200);

    alex = await as(browser, "agent@ithub.test", "Alex Agent");
  });

  test.afterAll(async () => {
    await query("update settings set value = 'false'::jsonb where key = 'teams.enabled'");
    // The endpoint reads the settings again within a few seconds: leave once it has, for the next spec.
    await expect
      .poll(async () => (await control("message", { user: RILEY, text: "still there?" })).status, {
        timeout: 15_000,
      })
      .toBe(503);
    await control("reset");
    await alex.context().close();
  });

  test("Riley sends /new and a description, sees the help article, and confirms the card", async () => {
    expect(
      (await control("message", { user: RILEY, text: `/new My dock stopped charging my laptop ${stamp}` })).status,
    ).toBe(200);
    const intake = await waitFor((t) => t.includes("These might help:") && t.includes(stamp));
    const text = read(intake.versions.at(-1));
    expect(text).toContain(article);
    expect(text).toContain("Still need IT? Check this and open a ticket:");

    const opened = await control("press", {
      user: RILEY,
      verb: "intake.create",
      messageId: intake.id,
      inputs: { title, urgency: "MEDIUM" },
    });
    expect(opened.status).toBe(200);
    expect(cardText(opened.body.value)).toMatch(/Sent to IT as INC-\d{6}\. I'll update this card as it moves\./);
    const [t] = await query<{ number: number; channel: string }>(
      "select number, channel from tickets where title = $1",
      [title],
    );
    expect(t!.channel).toBe("TEAMS");
    key = `INC-${String(t!.number).padStart(6, "0")}`;
    cardId = intake.id;
    expect(await latestOf(cardId)).toContain(`${key} · Incident`);
  });

  test("Alex picks it up and replies in the browser: the card updates in place, and the reply arrives", async () => {
    await alex.goto(`/tickets/${key}`);
    await alex.getByLabel("Assignee").selectOption({ label: "Alex Agent" });
    await expect(alex.getByTestId("status")).toHaveText("Assigned");
    const box = alex.getByTestId("reply-box");
    await box.getByRole("textbox", { name: "Reply" }).fill("Does the dock's light come on when the laptop is in?");
    await box.getByTestId("send-reply").click();
    await expect(alex.getByTestId("reply").last()).toContainText("dock's light");

    const reply = await waitFor((t) => t.startsWith(`Alex Agent in IT replied on ${key}`));
    expect(read(reply.versions[0])).toContain("Does the dock's light come on when the laptop is in?");
    await expect.poll(() => latestOf(cardId), { timeout: 20_000 }).toContain("With: Alex Agent");
    expect(await latestOf(cardId)).toContain("Does the dock's light come on");

    // Riley answers from the card.
    const answered = await control("press", {
      user: RILEY,
      verb: "ticket.reply",
      messageId: cardId,
      inputs: { reply: "No, it stays off." },
    });
    expect(answered.messageId).toBe(cardId);
    await alex.reload();
    await expect(alex.getByTestId("reply").last()).toContainText("No, it stays off.");
  });

  test("/mytickets and the tab list the ticket", async ({ page }) => {
    await control("message", { user: RILEY, text: "/mytickets" });
    const list = await waitFor((t) => t.includes(`**${key}**`));
    expect(read(list.versions.at(-1))).toContain(`**${key}** ${title}`);

    await expect(async () => {
      await page.goto(`${TEAMS}/tab?user=${encodeURIComponent(RILEY)}`);
      await expect(page.frameLocator("#tab").getByTestId("tab-person")).toHaveText("Riley Requester", {
        timeout: 5_000,
      });
    }).toPass({ timeout: 20_000 });
    const tab = page.frameLocator("#tab");
    await tab.getByRole("navigation", { name: "IT Hub" }).getByRole("link", { name: "My tickets" }).click();
    await expect(tab.getByTestId("my-tickets")).toContainText(key);
    await tab.getByTestId("tab-ticket").filter({ hasText: key }).click();
    await expect(tab.getByTestId("ticket-title")).toHaveText(title);
    await expect(tab.getByText("No, it stays off.").first()).toBeVisible();
  });

  test("Alex resolves it; Riley confirms the fix and rates it from the card", async ({ page }) => {
    await alex.getByRole("button", { name: "Resolved", exact: true }).click();
    const resolve = alex.getByRole("form", { name: "Resolve" });
    await resolve.getByLabel("Resolution code").selectOption("Hardware replaced");
    await resolve.getByLabel("Resolution notes").fill("Swapped the dock's power supply.");
    await resolve.getByRole("button", { name: "Resolved" }).click();
    await expect(alex.getByTestId("status")).toHaveText("Resolved");

    await expect.poll(() => latestOf(cardId), { timeout: 20_000 }).toContain("Is it working now?");
    expect(await latestOf(cardId)).toContain("Swapped the dock's power supply.");
    const fixed = await control("press", { user: RILEY, verb: "ticket.fixed", messageId: cardId });
    expect(cardText(fixed.body.value)).toContain("Thanks. The ticket is closed.");
    const rated = await control("press", {
      user: RILEY,
      verb: "ticket.rate",
      messageId: cardId,
      inputs: { score: "5" },
    });
    expect(cardText(rated.body.value)).toContain("You rated it 5 out of 5. Thanks.");

    const [t] = await query<{ status: string; csat_score: number; channel: string }>(
      "select status, csat_score, channel from tickets where title = $1",
      [title],
    );
    expect(t).toEqual({ status: "CLOSED", csat_score: 5, channel: "TEAMS" });
    await alex.reload();
    await expect(alex.getByTestId("status")).toHaveText("Closed");

    // The whole conversation, as the stand-in's Teams client draws it.
    await page.goto(`${TEAMS}/chat?user=${encodeURIComponent(RILEY)}`);
    await expect(page.locator(".bot").last()).toContainText(key);
    await page.screenshot({ path: "test-results/teams-acceptance.png", fullPage: true });
  });
});
