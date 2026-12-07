import { expect, test, type Page } from "@playwright/test";
import { TEAMS_PORT } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * The Teams bot (PLAN.md §13.3.5), through the Teams stand-in (docker/dev/teams), which plays the
 * Teams client: Riley messages the bot, sees a help article and the ticket to check, opens it; IT's
 * reply arrives as a message and the ticket's card updates in place; Riley says it's fixed and rates
 * it. Then status, mytickets and a pasted screenshot.
 */
const TEAMS = `http://localhost:${TEAMS_PORT}`;
const BOT_APP_ID = "b0b0b0b0-0000-4000-8000-000000000001";
const RILEY = "requester@ithub.test";
const CARD = "application/vnd.microsoft.card.adaptive";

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
const sent = async (user = RILEY): Promise<Sent[]> =>
  (await (await fetch(`${TEAMS}/_test/sent?user=${encodeURIComponent(user)}`)).json()) as Sent[];
const requests = async () => (await (await fetch(`${TEAMS}/_test/requests`)).json()) as Record<string, number>;
const cardOf = (a: Activity | undefined) => a?.attachments?.find((x) => x.contentType === CARD)?.content;

/** Every TextBlock's text in a card, nested ones included. */
function texts(card: unknown): string[] {
  const out: string[] = [];
  const visit = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(visit);
    if (!x || typeof x !== "object") return;
    const el = x as Element;
    if (el.type === "TextBlock") out.push(String(el.text));
    if (el.type === "FactSet")
      for (const f of el.facts as Array<{ title: string; value: string }>) out.push(`${f.title}: ${f.value}`);
    for (const k of ["body", "actions", "items", "columns", "card"]) visit(el[k]);
  };
  visit(card);
  return out;
}

/** The text of message `id`'s latest version (a card's text blocks, joined). */
async function latest(id: string): Promise<string> {
  const m = (await sent()).find((s) => s.id === id);
  const v = m?.versions.at(-1);
  return v ? (cardOf(v) ? texts(cardOf(v)).join("\n") : (v.text ?? "")) : "";
}

/** Waits for the bot's next message after `count` messages, and returns it. */
async function next(count: number): Promise<Sent> {
  await expect.poll(async () => (await sent()).length, { timeout: 20_000 }).toBeGreaterThan(count);
  return (await sent())[count]!;
}

let ticketKey = "";
let cardId = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  await control("reset");
  // A help article in Employee Help, which everyone may read.
  const km = await browser.newPage();
  await signInAs(km, "km@ithub.test");
  await km.goto("/shelves/employee-help");
  await km.getByRole("link", { name: "New book" }).click();
  await km.getByLabel("Name").fill("Desk Phones");
  await km.getByRole("button", { name: "Create book" }).click();
  await expect(km.getByRole("heading", { name: "Desk Phones" })).toBeVisible();
  await km.goto("/books/desk-phones/page/new");
  await km.getByLabel("Title").fill("No dial tone on a desk phone");
  await km.getByRole("button", { name: "Create page" }).click();
  await expect(km).toHaveURL(/\/edit$/);
  await km.getByTestId("editor").click();
  await km.keyboard.type("If your desk phone has no dial tone, check its network cable is in the port marked LAN.");
  await km.getByRole("button", { name: "Publish" }).click();
  await expect(km).toHaveURL(/\/books\/desk-phones\/page\/no-dial-tone-on-a-desk-phone$/);
  await km.close();

  // Teams on, with the stand-in's bot.
  const ada = await browser.newPage();
  await openTeamsAdmin(ada);
  const bot = ada.getByRole("form", { name: "Teams bot" });
  await bot.getByLabel("Bot app ID").fill(BOT_APP_ID);
  await bot.getByLabel("Client secret").fill("teams-dev-secret");
  await bot.getByRole("button", { name: "Save and check" }).click();
  await expect(ada.getByTestId("teams-state")).toHaveText("On");
  await ada.close();
  // The messaging endpoint reads the settings again within a few seconds.
  await expect
    .poll(async () => (await control("message", { user: "agent@ithub.test", text: "hello" })).status, {
      timeout: 15_000,
    })
    .toBe(200);
  await control("install", { user: RILEY });
  await control("reset");
});

test.afterAll(async () => {
  await query("update settings set value = 'false'::jsonb where key = 'teams.enabled'");
  await control("reset");
});

async function openTeamsAdmin(page: Page) {
  await signInAs(page, "admin@ithub.test");
  await expectSignedIn(page, "Ada Admin");
  await page.goto("/admin/teams");
  await expect(page.getByRole("heading", { name: "Microsoft Teams" })).toBeVisible();
}

test("a message: a help article, then the ticket to check; Open ticket sends it to IT", async () => {
  expect(
    (await control("message", { user: RILEY, text: "My desk phone has no dial tone since this morning" })).status,
  ).toBe(200);
  const msg = await next(0);
  const card = texts(cardOf(msg.versions[0]));
  expect(card[0]).toBe("These might help:");
  expect(card.join("\n")).toContain("No dial tone on a desk phone");
  expect(card).toContain("Still need IT? Check this and open a ticket:");
  expect((await requests()).typing).toBeGreaterThanOrEqual(1);

  const opened = await control("press", {
    user: RILEY,
    verb: "intake.create",
    inputs: { title: "Desk phone has no dial tone", urgency: "HIGH" },
  });
  expect(opened.status).toBe(200);
  expect(opened.body.type).toBe(CARD);
  expect(texts(opened.body.value).join("\n")).toMatch(/Sent to IT as INC-\d{6}\. I'll update this card as it moves\./);
  const [t] = await query<{ number: number; channel: string; urgency: string; title: string }>(
    "select number, channel, urgency, title from tickets order by created_at desc limit 1",
  );
  expect(t).toMatchObject({ channel: "TEAMS", urgency: "HIGH", title: "Desk phone has no dial tone" });
  ticketKey = `INC-${String(t!.number).padStart(6, "0")}`;
  cardId = msg.id;
  expect(opened.messageId).toBe(cardId);
  expect(await latest(cardId)).toContain(`${ticketKey} · Incident`);
  expect(await query("select 1 from teams_cards where activity_id = $1", [cardId])).toHaveLength(1);
  expect(
    await query("select 1 from deflections where outcome = 'TICKET_OPENED' and query like 'My desk phone%'"),
  ).toHaveLength(1);
});

test("IT's reply arrives as a message, and the ticket's card updates in place", async ({ page }) => {
  const before = (await sent()).length;
  await signInAs(page, "agent@ithub.test");
  await page.goto(`/tickets/${ticketKey}`);
  await page.getByLabel("Assignee").selectOption({ label: "Alex Agent" });
  await expect(page.getByTestId("status")).toHaveText("Assigned");
  const box = page.getByTestId("reply-box");
  await box.getByRole("textbox", { name: "Reply" }).fill("Is the cable in the port marked LAN?");
  await box.getByTestId("send-reply").click();
  await expect(page.getByTestId("reply").last()).toContainText("port marked LAN");

  const reply = await next(before);
  expect(reply.versions[0]!.text).toBe(
    `Alex Agent in IT replied on ${ticketKey} (Desk phone has no dial tone):\n\nIs the cable in the port marked LAN?`,
  );
  await expect.poll(() => latest(cardId), { timeout: 20_000 }).toContain("Is the cable in the port marked LAN?");
  expect(await latest(cardId)).toContain("With: Alex Agent");
  expect((await requests()).update).toBeGreaterThanOrEqual(1);

  // Riley answers from the card.
  const answered = await control("press", { user: RILEY, verb: "ticket.reply", inputs: { reply: "Yes, it is." } });
  expect(answered.messageId).toBe(cardId);
  expect(texts(answered.body.value)).toContain("Your reply was sent.");
  // The worker redraws the card from the bot's change too (without the note); the latest message is theirs.
  await expect
    .poll(
      async () => {
        const card = await latest(cardId);
        return /^You, /m.test(card) && !card.includes("Your reply was sent.");
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  await page.reload();
  await expect(page.getByTestId("reply").last()).toContainText("Yes, it is.");
});

test("resolved: It's fixed closes it, then the rating", async ({ page }) => {
  await signInAs(page, "agent@ithub.test");
  await page.goto(`/tickets/${ticketKey}`);
  await page.getByRole("button", { name: "Resolved", exact: true }).click();
  const resolve = page.getByRole("form", { name: "Resolve" });
  await resolve.getByLabel("Resolution code").selectOption("Hardware replaced");
  await resolve.getByLabel("Resolution notes").fill("Replaced the phone's network cable.");
  await resolve.getByRole("button", { name: "Resolved" }).click();
  await expect(page.getByTestId("status")).toHaveText("Resolved");

  await expect.poll(() => latest(cardId), { timeout: 20_000 }).toContain("Is it working now?");
  expect(await latest(cardId)).toContain("Replaced the phone's network cable.");

  const fixed = await control("press", { user: RILEY, verb: "ticket.fixed" });
  expect(texts(fixed.body.value)).toContain("Thanks. The ticket is closed.");
  const rated = await control("press", { user: RILEY, verb: "ticket.rate", inputs: { score: "5" } });
  expect(texts(rated.body.value)).toContain("You rated it 5 out of 5. Thanks.");
  await expect
    .poll(
      async () => {
        const card = await latest(cardId);
        return card.includes("You rated it 5 out of 5. Thanks.") && !card.includes("Thanks for the rating.");
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  const [t] = await query<{ status: string; csat_score: number }>(
    "select status, csat_score from tickets where number = $1 and type = 'INCIDENT'",
    [Number(ticketKey.slice(4))],
  );
  expect(t).toEqual({ status: "CLOSED", csat_score: 5 });
  await page.reload();
  await expect(page.getByTestId("status")).toHaveText("Closed");
});

test("a pasted screenshot is attached; status, mytickets and Show", async ({ page }) => {
  let count = (await sent()).length;
  await control("message", { user: RILEY, text: "SAP shows this error when I log in", images: ["png", "elsewhere"] });
  const intake = await next(count);
  expect(texts(cardOf(intake.versions[0]))).toContain("Attached: Screenshot 1.png");
  // The bot's token went to Teams' own address only.
  expect((await requests()).attachment).toBe(1);
  expect((await requests())["attachment-elsewhere"]).toBeUndefined();
  await control("press", { user: RILEY, verb: "intake.create" });
  const [t] = await query<{ id: string; number: number; files: string }>(
    `select t.id, t.number, (select string_agg(a.filename, ',') from attachments a where a.ticket_id = t.id) as files
     from tickets t order by t.created_at desc limit 1`,
  );
  expect(t!.files).toBe("Screenshot 1.png");
  const key = `INC-${String(t!.number).padStart(6, "0")}`;

  // status KEY: the ticket's card, which becomes its card in the chat; the old one says so.
  count = (await sent()).length;
  await control("message", { user: RILEY, text: `status ${key}` });
  const status = await next(count);
  expect(texts(cardOf(status.versions[0]))[0]).toBe(`${key} · Incident`);
  await expect.poll(() => latest(intake.id)).toContain("This ticket's latest card is further down this chat.");

  // mytickets: the list, with Show.
  count = (await sent()).length;
  await control("message", { user: RILEY, text: "mytickets" });
  const list = await next(count);
  expect(texts(cardOf(list.versions[0]))).toContain(`**${key}** SAP shows this error when I log in`);
  expect(texts(cardOf(list.versions[0])).join("\n")).not.toContain(ticketKey); // closed
  count = (await sent()).length;
  await control("press", { user: RILEY, verb: "ticket.show", messageId: list.id, match: { ticketId: t!.id } });
  const shown = await next(count);
  expect(texts(cardOf(shown.versions[0]))[0]).toBe(`${key} · Incident`);
  await expect.poll(() => latest(status.id)).toContain("This ticket's latest card is further down this chat.");

  // The chat, as the stand-in's Teams client draws it.
  await page.goto(`${TEAMS}/chat?user=${encodeURIComponent(RILEY)}`);
  await expect(page.locator(".bot").last()).toContainText(key);
  await page.screenshot({ path: "test-results/teams-bot.png", fullPage: true });
});
