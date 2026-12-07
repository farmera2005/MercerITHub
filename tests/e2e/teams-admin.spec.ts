import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { TEAMS_PORT } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Admin → Teams (PLAN.md §13.3.4). An Admin registers the bot (here with the Teams stand-in,
 * docker/dev/teams, which plays the Bot Framework, Teams' connector and the Teams client), the app
 * is installed for people and teams, the bot answers people in the organization, the worker sends
 * a test message, and the app package is built for the Teams admin center.
 */
const TEAMS = `http://localhost:${TEAMS_PORT}`;
const BOT_APP_ID = "b0b0b0b0-0000-4000-8000-000000000001";
const ADA_CHAT = "a:chat-a0000000-0000-4000-8000-000000000004";

type Dispatch = { status: number; body: unknown };
async function control<T = Dispatch>(path: string, body: object = {}): Promise<T> {
  const res = await fetch(`${TEAMS}/_test/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.ok, `stand-in ${path}`).toBe(true);
  return (await res.json()) as T;
}
type Sent = { id: string; conversationId: string; versions: Array<{ text?: string }> };
const sentTo = async (user: string): Promise<string[]> =>
  ((await (await fetch(`${TEAMS}/_test/sent?user=${encodeURIComponent(user)}`)).json()) as Sent[]).map(
    (s) => s.versions.at(-1)?.text ?? "",
  );
/** The people the bot can message (Admin → Teams counts them), by email. */
const reachable = async () =>
  (
    await query<{ email: string }>("select u.email from teams_conversation_refs r join users u on u.id = r.user_id")
  ).map((p) => p.email);
const requests = async () => (await (await fetch(`${TEAMS}/_test/requests`)).json()) as Record<string, number>;

const saved: Array<{ key: string; value: unknown }> = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await control("reset");
  saved.push(
    ...(await query<{ key: string; value: unknown }>(
      "select key, value from settings where key in ('tunnel.enabled', 'tunnel.host')",
    )),
  );
});

test.afterAll(async () => {
  // The other tests see IT Hub without Teams or remote access, as before.
  await query("update settings set value = 'false'::jsonb where key = 'teams.enabled'");
  await query("delete from settings where key in ('tunnel.enabled', 'tunnel.host')");
  for (const s of saved)
    await query("insert into settings (key, value, updated_at) values ($1, $2::jsonb, now())", [
      s.key,
      JSON.stringify(s.value),
    ]);
  await control("reset");
});

async function openTeamsAdmin(page: Page) {
  await signInAs(page, "admin@ithub.test");
  await expectSignedIn(page, "Ada Admin");
  await page.goto("/admin/teams");
  await expect(page.getByRole("heading", { name: "Microsoft Teams" })).toBeVisible();
}

test("an Admin registers the bot: a wrong secret is explained, the right one turns Teams on", async ({ page }) => {
  await openTeamsAdmin(page);
  // What's needed first: remote access isn't on yet; Microsoft sign-in is.
  await expect(page.getByTestId("teams-prerequisites")).toContainText("Remote access isn’t on yet");
  await expect(page.getByTestId("teams-prerequisites")).toContainText("Microsoft sign-in is set up");
  await expect(page.getByTestId("teams-package-blocked")).toHaveText(/Turn remote access on first/);
  await expect(page.getByTestId("teams-state")).toHaveText("Off");

  // While Teams is off, the messaging endpoint turns everything away. It reads the settings again
  // within a few seconds, and the spec before this one may have only just turned Teams off.
  await expect
    .poll(async () => (await control("message", { user: "admin@ithub.test", text: "hello?" })).status, {
      timeout: 15_000,
    })
    .toBe(503);

  const bot = page.getByRole("form", { name: "Teams bot" });
  await bot.getByLabel("Bot app ID").fill(BOT_APP_ID);
  await bot.getByLabel("Client secret").fill("not-the-secret");
  await bot.getByRole("button", { name: "Save and check" }).click();
  await expect(bot.getByRole("alert")).toContainText("Microsoft says the client secret is wrong");
  await expect(page.getByTestId("teams-state")).toHaveText("Off");

  await bot.getByLabel("Client secret").fill("teams-dev-secret");
  await bot.getByRole("button", { name: "Save and check" }).click();
  await expect(page.getByTestId("teams-check")).toHaveText("The bot signed in to Microsoft. Teams is on.");
  await expect(page.getByTestId("teams-state")).toHaveText("On");
  await expect(bot.getByLabel("Client secret")).toHaveAttribute("placeholder", "Saved: leave blank to keep it");
  expect(await query("select 1 from audit_events a where a::text like '%teams-dev-secret%'")).toHaveLength(0);
  expect(
    await query("select 1 from audit_events where action = 'secret.set' and entity_id = 'teams_bot_client_secret'"),
  ).toHaveLength(1);
});

test("installing the app reaches IT Hub: people, teams and their channels", async ({ page }) => {
  // Ada installs the app for herself; Teams adds it to two teams.
  const install = await control<{ install: Dispatch; update: Dispatch }>("install", { user: "admin@ithub.test" });
  expect([install.install.status, install.update.status]).toEqual([200, 200]);
  await control("install-team", { team: "IT Department" });
  await control("install-team", { team: "Mercer Landmark" });

  await openTeamsAdmin(page);
  // Everyone the bot can message: Ada now, with anyone an earlier spec installed the app for.
  const people = await reachable();
  expect(people).toContain("admin@ithub.test");
  await expect(page.getByTestId("teams-people")).toHaveText(String(people.length));
  await expect(page.getByTestId("teams-teams")).toHaveText("2");
  await expect(page.getByTestId("teams-last-activity")).not.toHaveText("None yet");

  const channels = page.getByRole("form", { name: "Teams channels" });
  await expect(channels.getByLabel("IT channel").locator("option")).toHaveText([
    "None",
    "IT Department › General",
    "IT Department › IT alerts",
    "Mercer Landmark › General",
    "Mercer Landmark › Announcements",
  ]);
  await channels.getByLabel("IT channel").selectOption({ label: "IT Department › IT alerts" });
  await channels.getByLabel("Announcements channel").selectOption({ label: "Mercer Landmark › Announcements" });
  await channels.getByRole("button", { name: "Save" }).click();
  await expect(channels.getByRole("status")).toHaveText("Saved.");
  await page.reload();
  await expect(page.getByLabel("IT channel")).toHaveValue("19:it-alerts@thread.tacv2");
  await expect(page.getByLabel("Announcements channel")).toHaveValue("19:announcements@thread.tacv2");

  // The app is removed from a team: its channels go.
  await control("remove-team", { team: "Mercer Landmark" });
  await page.reload();
  await expect(page.getByTestId("teams-teams")).toHaveText("1");
  await expect(page.getByLabel("IT channel").locator("option")).toHaveCount(3);
  await page.screenshot({ path: "test-results/teams-admin.png", fullPage: true });
});

test("the bot answers people in your organization, and only them", async () => {
  // Riley messages the bot: IT Hub knows them from Teams, and the bot can reach them from now on.
  expect((await control("message", { user: "requester@ithub.test", text: "hi" })).status).toBe(200);
  const [hello, ...more] = await sentTo("requester@ithub.test");
  expect(hello).toMatch(/^Hi Riley\. Tell me what's wrong/);
  expect(more).toEqual([]);
  const [riley] = await query<{ teams_used_at: Date | null; refs: string }>(
    `select u.teams_used_at, (select count(*) from teams_conversation_refs r where r.user_id = u.id)::text as refs
     from users u where u.entra_object_id = 'a0000000-0000-4000-8000-000000000002'`,
  );
  expect(riley?.teams_used_at).toBeTruthy();
  expect(riley?.refs).toBe("1");

  // A guest is told no; someone from another tenant gets nothing at all.
  await control("message", { user: "guest@partner.test", text: "hi" });
  expect(await sentTo("guest@partner.test")).toEqual([
    "Sorry: this app is only for people in our organization, not guests.",
  ]);
  expect((await control("message", { user: "outsider@other.test", text: "hi" })).status).toBe(200);
  expect(await sentTo("outsider@other.test")).toEqual([]);
  expect(await query("select 1 from users where email in ('guest@partner.test', 'outsider@other.test')")).toHaveLength(
    0,
  );

  // Without Teams' signature, nothing gets in.
  for (const token of ["none", "wrong-key", "wrong-audience"])
    expect((await control("raw", { user: "agent@ithub.test", text: "hi", token })).status, token).toBe(401);
  expect(await sentTo("agent@ithub.test")).toEqual([]);
});

test("the worker sends the Admin a test message, through Teams' throttling", async ({ page }) => {
  await openTeamsAdmin(page);
  await control("throttle", { count: 1 });
  await page.getByRole("button", { name: "Send me a test message" }).click();
  await expect(page.getByTestId("teams-test-result")).toHaveText("Sent to the worker: look in your chat with the bot.");
  await expect
    .poll(() => sentTo("admin@ithub.test"), { timeout: 20_000 })
    .toContain("This is a test message from IT Hub. Teams messages work.");
  expect((await requests())["429"]).toBe(1);
  await page.reload();
  await expect(page.getByTestId("teams-status")).not.toContainText("Nothing yet");
  await expect(page.getByTestId("teams-send-error")).toHaveCount(0);

  // Ada removed the app without IT Hub hearing: Teams refuses, and IT Hub forgets the chat.
  await control("gone", { user: "admin@ithub.test" });
  await page.getByRole("button", { name: "Send me a test message" }).click();
  await expect(page.getByTestId("teams-test-result")).toHaveText(/Sent to the worker/);
  await expect
    .poll(
      async () => (await query("select 1 from teams_conversation_refs where conversation_id = $1", [ADA_CHAT])).length,
      { timeout: 20_000 },
    )
    .toBe(0);
  await page.reload();
  await expect(page.getByTestId("teams-send-error")).toContainText(
    "Teams says the bot isn't in that conversation any more (HTTP 403",
  );
  const others = await reachable();
  expect(others).not.toContain("admin@ithub.test");
  await expect(page.getByTestId("teams-people")).toHaveText(String(others.length)); // Riley, with any others
  await expect(page.getByRole("button", { name: "Send me a test message" })).toBeDisabled();

  // Ada opens the app again.
  await control("install", { user: "admin@ithub.test" });
  await page.reload();
  await expect(page.getByTestId("teams-people")).toHaveText(String(others.length + 1));
});

test("the app package is built for the Teams admin center, at the internet address", async ({ page }) => {
  await query(
    `insert into settings (key, value, updated_at) values
       ('tunnel.enabled', 'true'::jsonb, now()), ('tunnel.host', '"help.ithub.test"'::jsonb, now())
     on conflict (key) do update set value = excluded.value`,
  );
  await openTeamsAdmin(page);
  // Pages and route handlers each keep the address settings for a few seconds (src/server/site.ts).
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("copy-messaging-endpoint")).toHaveText("https://help.ithub.test/api/teams/messages", {
      timeout: 1_000,
    });
  }).toPass({ timeout: 15_000 });
  await expect.poll(async () => (await page.request.get("/api/teams/package")).status(), { timeout: 15_000 }).toBe(200);
  const downloading = page.waitForEvent("download");
  await page.getByTestId("teams-package").click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/-teams-1\.0\.\d+\.zip$/);
  const files = unzipSync(new Uint8Array(readFileSync(await download.path())));
  expect(Object.keys(files).sort()).toEqual(["color.png", "manifest.json", "outline.png"]);
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!)) as {
    id: string;
    bots: Array<{ botId: string }>;
    staticTabs: Array<{ contentUrl?: string }>;
    validDomains: string[];
  };
  expect(manifest.id).toBe(BOT_APP_ID);
  expect(manifest.bots[0]!.botId).toBe(BOT_APP_ID);
  expect(manifest.staticTabs[0]!.contentUrl).toBe("https://help.ithub.test/teams/tab");
  expect(manifest.validDomains).toEqual(["help.ithub.test"]);
});

test("an Admin turns Teams off: the endpoint closes and the worker sends nothing", async ({ page }) => {
  await openTeamsAdmin(page);
  await page.getByRole("button", { name: "Turn Teams off" }).click();
  await expect(page.getByTestId("teams-state")).toHaveText("Off");
  // The endpoint reads the settings again within a few seconds (src/features/integrations/teams/app.ts).
  await expect
    .poll(async () => (await control("message", { user: "requester@ithub.test", text: "still there?" })).status, {
      timeout: 15_000,
    })
    .toBe(503);
  await expect(page.getByRole("button", { name: "Send me a test message" })).toBeDisabled();
  await page.getByRole("button", { name: "Turn Teams on" }).click();
  await expect(page.getByTestId("teams-state")).toHaveText("On");
  await expect
    .poll(async () => (await control("message", { user: "requester@ithub.test", text: "back?" })).status, {
      timeout: 15_000,
    })
    .toBe(200);
});
