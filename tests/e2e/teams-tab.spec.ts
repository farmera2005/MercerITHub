import { expect, test, type Frame, type Page } from "@playwright/test";
import { E2E_BASE_URL, TEAMS_PORT } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * The Teams tab (PLAN.md §13.3.6), through the Teams stand-in's host page (docker/dev/teams), which
 * frames IT Hub's tab and answers TeamsJS as Teams does, single sign-on included: Riley opens the tab
 * and is signed in without a prompt, asks for help, follows the ticket, replies with a file and sees
 * IT's answer. Then a deep link, the people Teams' sign-on doesn't let in, and the tab outside Teams.
 */
const TEAMS = `http://localhost:${TEAMS_PORT}`;
const BOT_APP_ID = "b0b0b0b0-0000-4000-8000-000000000001";
const RILEY = "requester@ithub.test";

const tabUrl = (user: string, extra = "") => `${TEAMS}/tab?user=${encodeURIComponent(user)}${extra}`;
/** IT Hub's page inside the host page's iframe. */
const tabFrame = (page: Page): Frame => page.frames().find((f) => f.parentFrame() === page.mainFrame())!;

let riley: Page;
let alex: Page;
let key = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  // Teams on, with the stand-in's bot (the tab signs in with Microsoft sign-in, set up for the tests).
  const ada = await browser.newPage();
  await openTeamsAdmin(ada);
  const bot = ada.getByRole("form", { name: "Teams bot" });
  await bot.getByLabel("Bot app ID").fill(BOT_APP_ID);
  await bot.getByLabel("Client secret").fill("teams-dev-secret");
  await bot.getByRole("button", { name: "Save and check" }).click();
  await expect(ada.getByTestId("teams-state")).toHaveText("On");
  await ada.close();
  riley = await browser.newPage();
  alex = await browser.newPage();
  await signInAs(alex, "agent@ithub.test");
  await expectSignedIn(alex, "Alex Agent");
});

test.afterAll(async () => {
  await query("update settings set value = 'false'::jsonb where key = 'teams.enabled'");
  await riley.close();
  await alex.close();
});

async function openTeamsAdmin(page: Page) {
  await signInAs(page, "admin@ithub.test");
  await expectSignedIn(page, "Ada Admin");
  await page.goto("/admin/teams");
  await expect(page.getByRole("heading", { name: "Microsoft Teams" })).toBeVisible();
}

test("Teams signs Riley in to the tab without a prompt, and Get help sends the ticket in through Teams", async () => {
  // The settings are read again within a few seconds of Admin → Teams turning Teams on.
  await expect(async () => {
    await riley.goto(tabUrl(RILEY));
    await expect(riley.frameLocator("#tab").getByTestId("tab-person")).toHaveText("Riley Requester", {
      timeout: 5_000,
    });
  }).toPass({ timeout: 20_000 });
  const tab = riley.frameLocator("#tab");
  await expect(tab.getByRole("heading", { name: "Get help from IT" })).toBeVisible();
  expect(await riley.evaluate(() => (window as unknown as { calls: string[] }).calls)).toEqual(
    expect.arrayContaining(["initialize", "getContext", "authentication.getAuthToken"]),
  );
  // The tab is a requester's IT Hub, whatever else the person may do in the browser.
  await expect(tab.getByRole("navigation", { name: "IT Hub" }).getByRole("link", { name: "My tickets" })).toBeVisible();
  await expect(tab.getByTestId("open-in-browser")).toHaveAttribute("href", `${E2E_BASE_URL}/portal`);

  await tab.getByTestId("describe-problem").fill("Teams camera shows a black screen");
  await tab.getByTestId("open-form").click();
  const form = tab.getByRole("form", { name: "Describe your problem to IT" });
  await form.getByRole("textbox", { name: "Details" }).fill("Since this morning, in every meeting.");
  await form.getByLabel("How urgent is it?").selectOption({ label: "It slows me down" });
  await form.getByTestId("create-ticket").click();
  await expect(tab.getByTestId("ticket-key")).toHaveText(/^INC-\d{6}$/);
  key = (await tab.getByTestId("ticket-key").innerText()).trim();
  expect(tabFrame(riley).url()).toBe(`${E2E_BASE_URL}/teams/tickets/${key}?created=1`);
  await expect(tab.getByText(`Sent to IT as ${key}.`)).toBeVisible();
  await expect(tab.getByTestId("properties")).toHaveCount(0);

  const [t] = await query<{ channel: string; email: string }>(
    `select t.channel, u.email from tickets t join users u on u.id = t.requester_id
      where t.title = 'Teams camera shows a black screen'`,
  );
  expect(t).toEqual({ channel: "TEAMS", email: RILEY });
});

test("My tickets; a reply with a screenshot goes through the tab's own upload, and IT's answer shows", async () => {
  const tab = riley.frameLocator("#tab");
  await tab.getByRole("navigation", { name: "IT Hub" }).getByRole("link", { name: "My tickets" }).click();
  await expect(tab.getByTestId("my-tickets")).toContainText(key);
  await tab.getByTestId("tab-ticket").filter({ hasText: key }).click();
  await expect(tab.getByTestId("ticket-title")).toHaveText("Teams camera shows a black screen");

  const box = tab.getByTestId("reply-box");
  await box.getByRole("textbox", { name: "Reply" }).fill("Here's what it looks like.");
  await box.locator('input[type="file"]').setInputFiles({
    name: "black-screen.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await expect(box.getByRole("button", { name: "Remove black-screen.png" })).toBeVisible();
  await box.getByTestId("send-reply").click();
  await expect(tab.getByTestId("reply").last()).toContainText("what it looks like");
  const file = tab.getByTestId("reply").last().getByTestId("ticket-file");
  await expect(file).toContainText("black-screen.png");
  const href = (await file.getAttribute("href"))!;
  expect(href).toMatch(/^\/teams\/api\/files\/[0-9a-f-]{36}$/);
  // The tab downloads it with its own session once it's scanned; nobody else can.
  await expect
    .poll(async () => tabFrame(riley).evaluate(async (h) => (await fetch(h)).status, href), { timeout: 20_000 })
    .toBe(200);
  expect((await fetch(`${E2E_BASE_URL}${href}`)).status).toBe(401);
  const [c] = await query<{ channel: string }>(
    `select c.channel from ticket_comments c join tickets t on t.id = c.ticket_id
      where t.title = 'Teams camera shows a black screen' order by c.created_at desc limit 1`,
  );
  expect(c!.channel).toBe("TEAMS");

  // IT answers in the browser; Riley sees it in the tab.
  await alex.goto(`/tickets/${key}`);
  await expect(alex.getByTestId("conversation")).toContainText("via teams");
  const reply = alex.getByTestId("reply-box");
  await reply.getByRole("textbox", { name: "Reply" }).fill("Thanks. Close Teams fully and open it again?");
  await reply.getByTestId("send-reply").click();
  await expect(alex.getByTestId("reply").last()).toContainText("Close Teams fully");
  await tabFrame(riley).goto(`${E2E_BASE_URL}/teams/tickets/${key}`);
  await expect(tab.getByTestId("conversation")).toContainText("Close Teams fully and open it again?");
});

test("a request from the catalog, in the tab", async () => {
  const tab = riley.frameLocator("#tab");
  await tab.getByRole("navigation", { name: "IT Hub" }).getByRole("link", { name: "Get help" }).click();
  await tab
    .getByTestId("catalog")
    .getByRole("link", { name: /Password or MFA reset/ })
    .click();
  const form = tab.getByRole("form", { name: "Password or MFA reset" });
  await form.getByLabel("What do you need").selectOption("Authenticator (MFA)");
  await form.getByLabel("A phone number we can reach you on").fill("419-555-0142");
  await form.getByTestId("submit-request").click();
  await expect(tab.getByTestId("ticket-key")).toHaveText(/^REQ-\d{6}$/);
  expect(tabFrame(riley).url()).toMatch(/\/teams\/tickets\/REQ-\d{6}\?created=1$/);
});

test("a link to a ticket in Teams opens it in the tab", async () => {
  await riley.goto(tabUrl(RILEY, `&sub=${key}`));
  const tab = riley.frameLocator("#tab");
  await expect(tab.getByTestId("ticket-key")).toHaveText(key);
  expect(tabFrame(riley).url()).toBe(`${E2E_BASE_URL}/teams/tickets/${key}`);
});

test("guests, other organizations and bad tokens are told no, and Admin → Teams says why", async ({ browser }) => {
  const refusal = async (url: string) => {
    const page = await browser.newPage();
    await page.goto(url);
    const text = await page.frameLocator("#tab").getByTestId("tab-refused").innerText();
    await page.close();
    return text;
  };
  expect(await refusal(tabUrl("guest@partner.test"))).toContain("only for people in our organization, not guests");
  expect(await refusal(tabUrl("outsider@other.test"))).toContain("Your Teams sign-in couldn't be checked.");
  expect(await refusal(tabUrl(RILEY, "&token=none"))).toContain("Teams couldn't sign you in to IT Hub.");
  expect(await refusal(tabUrl(RILEY, "&token=wrong-key"))).toContain("Your Teams sign-in couldn't be checked.");
  expect(await refusal(tabUrl(RILEY, "&token=wrong-scope"))).toContain("use IT Hub in your browser");

  const ada = await browser.newPage();
  await openTeamsAdmin(ada);
  await expect(ada.getByTestId("teams-tab-sign-in")).toContainText("The last sign-in to the tab was refused");
  await expect(ada.getByTestId("teams-tab-sign-in")).toContainText("access_as_user");
  // A sign-in that works afterwards clears it.
  await riley.goto(tabUrl(RILEY));
  await expect(riley.frameLocator("#tab").getByTestId("tab-person")).toHaveText("Riley Requester");
  await ada.reload();
  await expect(ada.getByTestId("teams-tab-sign-in")).toContainText("Last sign-in to the tab:");
  await ada.close();
});

test("outside Teams: the tab says so, only Teams may frame it, and its session stays in the tab", async ({
  browser,
}) => {
  const page = await browser.newPage();
  await page.goto("/teams/tickets");
  await expect(page).toHaveURL(/\/teams\/tab\?next=%2Fteams%2Ftickets$/);
  await expect(page.getByTestId("tab-refused")).toContainText("This page is IT Hub’s tab in Microsoft Teams.");
  await expect(page.getByRole("link", { name: "use IT Hub in your browser" })).toHaveAttribute(
    "href",
    `${E2E_BASE_URL}/portal`,
  );
  await page.close();

  const csp = async (path: string) => (await fetch(`${E2E_BASE_URL}${path}`)).headers.get("content-security-policy")!;
  expect(await csp("/teams/tab")).toContain(
    `frame-ancestors 'self' https://teams.microsoft.com https://*.teams.microsoft.com`,
  );
  expect(await csp("/teams/tab")).toContain(TEAMS);
  expect(await csp("/sign-in")).toContain("frame-ancestors 'self';");

  // The tab's session, as the tab gets it: Teams' token for Riley, sent from IT Hub's own page.
  const token = /const TOKEN = "([^"]+)"/.exec(await (await fetch(tabUrl(RILEY))).text())![1]!;
  const signIn = (origin: string) =>
    fetch(`${E2E_BASE_URL}/teams/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ token }),
    });
  expect((await signIn("https://evil.example")).status).toBe(403);
  const res = await signIn(E2E_BASE_URL);
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  expect(cookie).toMatch(/^ith_teams=/);

  const open = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${E2E_BASE_URL}${path}`, { headers: { cookie, ...headers }, redirect: "manual" });
  expect((await open("/teams")).status).toBe(200);
  // Not a browser session: the rest of IT Hub doesn't take it, even if the request says it's the tab's.
  const portal = await open("/portal", { "x-ith-surface": "teams" });
  expect(portal.status).toBe(307);
  expect(portal.headers.get("location")).toContain("/sign-in");
  expect((await open("/api/v1/tickets")).status).toBe(401);
});
