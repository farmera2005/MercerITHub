import { expect, test } from "@playwright/test";
import { NINJAONE_PORT } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Admin → NinjaOne (decision 45). An Admin connects to NinjaOne (here the stand-in,
 * docker/dev/ninjaone), imports its tickets as a job on Admin → Imports, then keeps pulling new and
 * changed ones until the switch-over. Brought-over tickets link back to NinjaOne.
 */
const N1 = `http://localhost:${NINJAONE_PORT}`;
const control = (path: string, body: object = {}) =>
  fetch(`${N1}/_test/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const PREFIX: Record<string, string> = { INCIDENT: "INC", SERVICE_REQUEST: "REQ" };
async function keyOf(ninjaOneId: number): Promise<string> {
  const [t] = await query<{ type: string; number: number }>(
    `select t.type, t.number from tickets t join external_refs r on r.entity_id = t.id
     where r.system = 'ninjaone' and r.external_type = 'ticket' and r.external_id = $1`,
    [String(ninjaOneId)],
  );
  expect(t, `NinjaOne #${ninjaOneId} brought over`).toBeDefined();
  return `${PREFIX[t!.type]}-${String(t!.number).padStart(6, "0")}`;
}

test.beforeAll(async ({ browser }) => {
  await control("reset");
  // Alex signs in once, so IT Hub knows NinjaOne's technician agent@ithub.test as an agent.
  const context = await browser.newContext();
  const page = await context.newPage();
  await signInAs(page, "agent@ithub.test");
  await expectSignedIn(page, "Alex Agent");
  await context.close();
});

test.afterAll(async () => {
  // No more pulls, and the other tests see the service desk as before.
  await query("update settings set value = 'false'::jsonb where key = 'ninjaone.pull.enabled'");
  await query("update tickets set deleted_at = now() where channel = 'IMPORT' and deleted_at is null");
});

test("an Admin connects NinjaOne, imports its tickets, then keeps pulling", async ({ page }) => {
  test.setTimeout(120_000);
  await signInAs(page, "admin@ithub.test");
  await expectSignedIn(page, "Ada Admin");
  await page.goto("/admin/ninjaone");
  await expect(page.getByRole("heading", { name: "NinjaOne tickets" })).toBeVisible();

  // 1-2. Connect: the address, the API app's client ID and secret.
  const connection = page.getByRole("form", { name: "NinjaOne connection" });
  await connection.getByLabel("NinjaOne address").fill(N1);
  await connection.getByLabel("Client ID").fill("ithub-ninjaone");
  await connection.getByLabel("Client secret").fill("ninjaone-dev-secret");
  await connection.getByRole("button", { name: "Save and check" }).click();
  await expect(page.getByTestId("ninjaone-check")).toHaveAttribute("data-ok", "true");
  await expect(page.getByTestId("ninjaone-check")).toContainText("Connected: 2 board(s)");
  await expect(page.getByTestId("ninjaone-secret-state")).toHaveText("Saved, encrypted.");
  expect(await query("select 1 from audit_events a where a::text like '%ninjaone-dev-secret%'")).toHaveLength(0);

  // 3. The board with every ticket is picked to start with; the whole history comes over.
  await expect(page.getByLabel("Board")).toHaveValue("1");
  await expect(page.getByLabel("Created on or after")).toHaveValue("");

  // 4. Import now: a job, followed on the page until it finishes.
  await page.getByRole("button", { name: "Import now" }).click();
  await expect(page.getByTestId("ninjaone-imported")).toHaveText("5 ticket(s) brought over so far.", {
    timeout: 60_000,
  });
  const imports = page.getByTestId("ninjaone-imports");
  await expect(imports).toContainText("Finished");
  await expect(imports).toContainText("5 new");
  await page.screenshot({ path: "test-results/ninjaone-imported.png", fullPage: true });

  await imports.getByRole("link", { name: "Report" }).first().click();
  await expect(page.getByTestId("import-status")).toHaveText("Finished");
  await expect(page.locator('[data-row="created"]')).toContainText("5");
  await expect(page.getByTestId("import-warnings")).toContainText(
    "Taylor Tech (taylor.tech@ithub.test) isn't an agent in IT Hub",
  );
  await page.goto("/admin/imports");
  await expect(page.getByTestId("ninjaone-import-jobs")).toContainText(N1);

  // The ticket, as it was in NinjaOne, with a link back.
  await page.goto(`/tickets/${await keyOf(1201)}`);
  await expect(page.getByTestId("ticket-title")).toHaveText("VPN drops every few minutes at Hoopeston");
  const source = page.getByTestId("ticket-ninjaone");
  await expect(source).toContainText("from NinjaOne #1201");
  await expect(source.getByRole("link")).toHaveAttribute("href", `${N1}/#/ticketing/ticket/1201`);
  const conversation = page.getByTestId("conversation");
  await expect(conversation).toContainText("The VPN disconnects every 5 minutes");
  await expect(conversation).toContainText("Raised the DPD timeout to 60 s. Fixed.");
  await expect(page.getByTestId("internal-note")).toContainText("DPD timeout too short");
  // Nobody was notified about history.
  expect(
    await query("select 1 from notifications n join tickets t on t.id = n.ticket_id where t.channel = 'IMPORT'"),
  ).toHaveLength(0);

  // 5. Keep pulling, then work goes on in NinjaOne: a new comment, a new ticket.
  await page.goto("/admin/ninjaone");
  const pull = page.getByRole("form", { name: "Keep pulling" });
  await pull.getByRole("checkbox").check();
  await pull.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("ninjaone-pull-state")).toBeVisible();

  await control("comment", {
    ticketId: 1203,
    body: "Fitted the new roller; printing fine.",
    author: "agent@ithub.test",
  });
  await control("ticket", {
    id: 1206,
    subject: "Wi-Fi down in the shop",
    requester: "requester@ithub.test",
    description: "No Wi-Fi since 8am.",
  });
  await pull.getByRole("button", { name: "Pull now" }).click();
  await expect(page.getByTestId("ninjaone-pull-queued")).toBeVisible();
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("ninjaone-imported")).toHaveText("6 ticket(s) brought over so far.", {
      timeout: 1000,
    });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByTestId("ninjaone-pull-state")).toContainText("Last pull");

  await page.goto(`/tickets/${await keyOf(1203)}`);
  await expect(page.getByTestId("conversation")).toContainText("Fitted the new roller; printing fine.");
  const fitted = await query(
    `select 1 from ticket_comments c join external_refs r on r.entity_id = c.ticket_id
     where r.system = 'ninjaone' and r.external_id = '1203' and c.body_text like 'Fitted the new roller%'`,
  );
  expect(fitted).toHaveLength(1);
  await page.goto(`/tickets/${await keyOf(1206)}`);
  await expect(page.getByTestId("ticket-title")).toHaveText("Wi-Fi down in the shop");
});
