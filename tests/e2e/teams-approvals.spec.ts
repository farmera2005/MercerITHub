import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_BASE_URL, TEAMS_PORT } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Approvals and posts in Teams (PLAN.md §13.3.7, acceptance 2), through the Teams stand-in: an
 * agent sends a Normal change for approval; Sam, in the change approval group, gets its card in
 * Teams and approves it there; the change is Scheduled, the card says who approved it, and the
 * audit log records the decision as made in Teams. Then a P1 incident in the IT channel, and the
 * Teams column in notification settings.
 */
const TEAMS = `http://localhost:${TEAMS_PORT}`;
const BOT_APP_ID = "b0b0b0b0-0000-4000-8000-000000000001";
const SAM = "secagent@ithub.test";
const CARD = "application/vnd.microsoft.card.adaptive";
const IT_CHANNEL = "19:it-alerts@thread.tacv2";

type Element = Record<string, unknown>;
type Activity = { type?: string; text?: string; attachments?: Array<{ contentType: string; content: Element }> };
type Sent = { id: string; conversationId: string; versions: Activity[] };
type Answer = { status: number; body: { type?: string; value?: unknown }; messageId?: string };

async function control<T = Answer>(path: string, body: object = {}): Promise<T> {
  const res = await fetch(`${TEAMS}/_test/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.ok, `stand-in ${path}`).toBe(true);
  return (await res.json()) as T;
}
const sentTo = async (who: { user: string } | { conversation: string }): Promise<Sent[]> => {
  const [k, v] = Object.entries(who)[0]!;
  return (await (await fetch(`${TEAMS}/_test/sent?${k}=${encodeURIComponent(v)}`)).json()) as Sent[];
};
const cardOf = (a: Activity | undefined) => a?.attachments?.find((x) => x.contentType === CARD)?.content;

/** A card's text, as Teams shows it (Markdown escapes dropped), and its buttons. */
function read(card: unknown): { text: string; buttons: Element[] } {
  const lines: string[] = [];
  const buttons: Element[] = [];
  const visit = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(visit);
    if (!x || typeof x !== "object") return;
    const el = x as Element;
    if (el.type === "TextBlock") lines.push(String(el.text));
    if (el.type === "FactSet")
      for (const f of el.facts as Array<{ title: string; value: string }>) lines.push(`${f.title}: ${f.value}`);
    if (String(el.type).startsWith("Action.")) buttons.push(el);
    for (const k of ["body", "actions", "items", "columns", "card"]) visit(el[k]);
  };
  visit(card);
  return { text: lines.join("\n").replace(/\\([\\`*_[\]()#>~|!])/g, "$1"), buttons };
}
const latest = (m: Sent) => read(cardOf(m.versions.at(-1)));

/** "YYYY-MM-DD", n days from today. */
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test.describe.serial("Teams approvals and posts", () => {
  let ada: Page;
  let alex: Page;
  const stamp = Date.now().toString(36);
  const title = `Replace the Celina core switch ${stamp}`;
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
    ada = await as(browser, "admin@ithub.test", "Ada Admin");
    alex = await as(browser, "agent@ithub.test", "Alex Agent");

    // Teams on, with the stand-in's bot.
    await ada.goto("/admin/teams");
    const bot = ada.getByRole("form", { name: "Teams bot" });
    await bot.getByLabel("Bot app ID").fill(BOT_APP_ID);
    await bot.getByLabel("Client secret").fill("teams-dev-secret");
    await bot.getByRole("button", { name: "Save and check" }).click();
    await expect(ada.getByTestId("teams-state")).toHaveText("On");
    // The messaging endpoint reads the settings again within a few seconds.
    // Sam installs the app: from then on the bot can reach them.
    await expect
      .poll(async () => (await control<{ install: { status: number } }>("install", { user: SAM })).install.status, {
        timeout: 15_000,
      })
      .toBe(200);

    // The app in the IT Department team; its IT alerts channel gets the P1/P2 posts.
    await control("install-team", { team: "IT Department" });
    await ada.reload();
    const channels = ada.getByRole("form", { name: "Teams channels" });
    await channels.getByLabel("IT channel").selectOption({ label: "IT Department › IT alerts" });
    await channels.getByRole("button", { name: "Save" }).click();
    await expect(channels.getByRole("status")).toHaveText("Saved.");

    // IT-Security approves changes.
    await ada.goto("/admin/changes");
    const settings = ada.getByRole("form", { name: "Change settings" });
    const group = settings.getByLabel("Change approval group");
    await group.selectOption((await group.locator("option", { hasText: "IT-Security" }).getAttribute("value"))!);
    await settings.getByRole("button", { name: "Save" }).click();
    await expect(settings.getByText("Saved.")).toBeVisible();
  });

  test.afterAll(async () => {
    await query("update settings set value = 'false'::jsonb where key = 'teams.enabled'");
    await query("delete from settings where key = 'teams.itChannel'");
    await control("reset");
    for (const p of [ada, alex]) await p.context().close();
  });

  test("an agent sends a Normal change for approval; the approval group's member gets the card in Teams", async () => {
    const day = inDays(45);
    await alex.goto("/changes/new");
    const form = alex.getByRole("form", { name: "New change" });
    await form.getByLabel("Title").fill(title);
    await form.getByLabel("Why it's needed").fill("The switch is out of support and drops ports.");
    for (const select of await form.getByTestId("risk").locator("select").all())
      await select.selectOption({ index: 1 }); // the first answer: no points
    await form.getByLabel("Impact").fill("Celina's wired network is down for about an hour.");
    await form.getByLabel("Implementation plan").fill("Stack the new switch, move the uplinks, then the ports.");
    await form.getByLabel("Test plan").fill("Sign in on a wired PC at Celina.");
    await form.getByLabel("Backout plan").fill("Move the uplinks back to the old switch.");
    await form.getByLabel("Starts").fill(`${day}T22:00`);
    await form.getByLabel("Ends").fill(`${day}T23:30`);
    await form.getByTestId("save-change").click();
    await expect(alex).toHaveURL(/\/tickets\/CHG-\d{6}$/);
    key = (await alex.getByTestId("ticket-key").innerText()).trim();
    await alex.getByTestId("properties").getByRole("button", { name: "Send for approval" }).click();
    await expect(alex.getByTestId("status")).toHaveText("Awaiting approval");

    // One message: the card, not a notification saying the same as well.
    await expect
      .poll(async () => (await sentTo({ user: SAM })).filter((m) => latest(m).text.includes(key)).length, {
        timeout: 20_000,
      })
      .toBe(1);
    const msg = (await sentTo({ user: SAM })).find((m) => latest(m).text.includes(key))!;
    cardId = msg.id;
    const card = latest(msg);
    expect(card.text).toContain(`${key} · Normal change · needs approval`);
    expect(card.text).toContain(title);
    expect(card.text).toContain("Asked by: Alex Agent");
    expect(card.text).toContain("Risk: Low");
    expect(card.text).toMatch(/Window: \{\{DATE\(.+\)\}\} \{\{TIME\(.+\)\}\} to /);
    expect(card.buttons.map((b) => b.title)).toEqual(["Approve", "Reject", "Open in browser"]);
  });

  test("Sam approves it in Teams: the change is Scheduled, the card says who, the audit says Teams", async () => {
    const answer = await control("press", {
      user: SAM,
      verb: "approval.approve",
      messageId: cardId,
      inputs: { comment: "Fine for that night." },
    });
    expect(answer.status).toBe(200);
    const card = read(answer.body.value);
    expect(card.text).toMatch(/Approved by Sam Security, \{\{DATE\(/);
    expect(card.text).toContain("You approved it. The change is scheduled.");
    expect(card.buttons.map((b) => b.title)).toEqual(["Open in browser"]);

    await alex.reload();
    await expect(alex.getByTestId("status")).toHaveText("Scheduled");
    const [audit] = await query<{ summary: string; actor: string }>(
      `select a.summary, u.name as actor from audit_events a join users u on u.id = a.actor_id
       where a.action = 'approval.approve' and a.summary like $1 order by a.occurred_at desc limit 1`,
      [`${key}%`],
    );
    expect(audit).toEqual({
      summary: expect.stringMatching(/approved by Sam Security via teams$/),
      actor: "Sam Security",
    });
    const [approval] = await query<{ decided_via: string; comment: string }>(
      "select decided_via, comment from approvals a join tickets t on t.id = a.ticket_id where t.title = $1",
      [title],
    );
    expect(approval).toEqual({ decided_via: "TEAMS", comment: "Fine for that night." });

    // The approval page in the browser says it too.
    const link = card.buttons.find((b) => b.title === "Open in browser")!.url as string;
    await ada.goto(new URL(link).pathname);
    await expect(ada.getByTestId("approval-state")).toContainText("Approved by Sam Security in Teams");

    // The worker redraws the card from the change (without the note): who approved it stays.
    await expect
      .poll(async () => latest((await sentTo({ user: SAM })).find((m) => m.id === cardId)!).text, { timeout: 20_000 })
      .not.toContain("You approved it.");
    expect(latest((await sentTo({ user: SAM })).find((m) => m.id === cardId)!).text).toContain(
      "Approved by Sam Security",
    );
  });

  test("a P1 incident is posted in the IT channel and updated as it moves", async () => {
    const incident = `Payroll server unreachable ${stamp}`;
    await alex.goto("/tickets/new");
    const form = alex.getByRole("form", { name: "New ticket" });
    await form.getByLabel("From").fill("riley");
    await alex.getByRole("option", { name: /Riley Requester/ }).click();
    await form.getByLabel("Title").fill(incident);
    await form.getByLabel("Impact").selectOption("HIGH");
    await form.getByLabel("Urgency").selectOption("HIGH");
    await form.getByTestId("create-ticket").click();
    await expect(alex.getByTestId("priority")).toHaveText("P1");
    const inc = (await alex.getByTestId("ticket-key").innerText()).trim();

    const post = async () =>
      (await sentTo({ conversation: IT_CHANNEL })).find((m) => latest(m).text.includes(incident));
    await expect.poll(async () => !!(await post()), { timeout: 20_000 }).toBe(true);
    const first = latest((await post())!);
    expect(first.text).toContain(`P1 incident · ${inc}`);
    expect(first.text).toContain("Status: New");
    expect(first.buttons.map((b) => b.title)).toEqual(["Open in IT Hub"]);

    await alex.getByLabel("Assignee").selectOption({ label: "Alex Agent" });
    await expect(alex.getByTestId("status")).toHaveText("Assigned");
    await expect.poll(async () => latest((await post())!).text, { timeout: 20_000 }).toContain("With: Alex Agent");
    // Updated in place: still one message.
    expect((await sentTo({ conversation: IT_CHANNEL })).filter((m) => latest(m).text.includes(incident))).toHaveLength(
      1,
    );
  });

  test("notification settings have a Teams column; approvals there are on for Sam", async ({ browser }) => {
    const sam = await as(browser, SAM, "Sam Security");
    await sam.goto("/notifications/settings");
    await expect(sam.getByLabel("A request or a change needs my approval: Teams")).toBeChecked();
    await expect(sam.getByTestId("teams-not-installed")).toHaveCount(0);
    await sam.context().close();
  });
});
