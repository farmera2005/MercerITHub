import { expect, test, type Page } from "@playwright/test";
import { E2E_BASE_URL, E2E_MAILBOX, GRAPH_PORT } from "./env";
import { expectSignedIn, signInAs } from "./helpers";

/**
 * Email intake and outgoing mail against the Graph stand-in (PLAN.md §10.3.8), acceptance
 * criterion 1: an email becomes a ticket within 2 minutes, an agent's reply goes out with the
 * ticket key and threading headers, and the requester's answer lands on the same ticket. The
 * worker reads the stand-in every 5 seconds (EMAIL_POLL_SECONDS in the e2e environment).
 */
const GRAPH = `http://localhost:${GRAPH_PORT}`;
const TWO_MINUTES = 120_000;

type Sent = { subject: string; to: string[]; messageId: string; inReplyTo: string | null; html: string };

async function deliver(body: Record<string, unknown>): Promise<{ internetMessageId: string }> {
  const res = await fetch(`${GRAPH}/_test/deliver`, { method: "POST", body: JSON.stringify(body) });
  expect(res.status).toBe(201);
  return res.json();
}
const sent = async (): Promise<Sent[]> => (await fetch(`${GRAPH}/_test/sent`)).json();

test.describe.serial("email to and from the help desk mailbox", () => {
  let ada: Page; // admin
  let alex: Page; // agent
  let key = "";
  let firstMessageId = "";
  const subject = `Scanner at Celina won't scan to email ${Date.now()}`;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(TWO_MINUTES);
    await fetch(`${GRAPH}/_test/reset`, { method: "POST" });
    ada = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    alex = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await signInAs(ada, "admin@ithub.test");
    await expectSignedIn(ada, "Ada Admin");
    await signInAs(alex, "agent@ithub.test");
    await expectSignedIn(alex, "Alex Agent");
  });

  test.afterAll(async () => {
    // Leave email off for the other specs.
    await ada.goto("/admin/email");
    const off = ada.getByRole("button", { name: "Turn email off" });
    if (await off.isVisible()) await off.click();
    await ada.context().close();
    await alex.context().close();
  });

  test("an Admin enters the mailbox, signs in to it, checks it and turns email on", async () => {
    await ada.goto("/admin/email");
    await ada.getByLabel("Mailbox address").fill(E2E_MAILBOX);
    await ada.getByTestId("save-email").click();
    // The recommended way in (decision 42): sign in on Microsoft's page (the stand-in signs in at once).
    await expect(ada.getByTestId("connection-signin")).toBeChecked();
    await expect(ada.getByText("/api/email/connect/callback")).toBeVisible(); // the redirect URI to add in Entra
    await ada.getByTestId("mailbox-signin").click();
    await expect(ada).toHaveURL(/\/admin\/email\?signedIn=/);
    await expect(ada.getByTestId("mailbox-signed-in")).toContainText(`Signed in as ${E2E_MAILBOX}`);
    await ada.getByTestId("check-mailbox").click();
    const checks = ada.getByTestId("mailbox-checks");
    await expect(checks.locator('li[data-status="ok"]')).toHaveCount(3);
    await expect(checks).toContainText(`Signed in to Microsoft as ${E2E_MAILBOX}`);
    await ada.screenshot({ path: "test-results/email-signin.png", fullPage: true });
    // Not until NinjaOne has let go of the mailbox.
    await expect(ada.getByTestId("email-on")).toBeDisabled();
    await ada.getByLabel(/NinjaOne no longer reads this mailbox/).check();
    await ada.getByTestId("email-on").click();
    await expect(ada.getByTestId("email-status")).toContainText("Email is on");
  });

  test("an email becomes a ticket within 2 minutes", async () => {
    test.setTimeout(TWO_MINUTES + 30_000);
    const delivered = await deliver({
      from: { name: "Riley Requester", address: "requester@ithub.test" },
      subject,
      html: `<p>It shows error 0x2 since this morning.</p><div id="Signature"><p>Riley<br>Grain accounting</p></div>`,
    });
    firstMessageId = delivered.internetMessageId;
    await expect(async () => {
      await alex.goto("/tickets?queue=unassigned");
      await expect(alex.getByTestId("queue")).toContainText(subject, { timeout: 1_000 });
    }).toPass({ timeout: TWO_MINUTES, intervals: [2_000] });
    await alex.getByRole("link", { name: subject }).click();
    key = (await alex.getByTestId("ticket-key").innerText()).trim();
    await expect(alex.getByTestId("conversation")).toContainText("via email");
    await expect(alex.getByTestId("conversation")).toContainText("It shows error 0x2");
    // The signature was cut; the full original is one click away.
    await expect(alex.getByTestId("conversation")).not.toContainText("Grain accounting");
    await alex.getByRole("link", { name: "Full email" }).click();
    await expect(alex.getByTestId("full-email")).toContainText("Grain accounting");
    await alex.goBack();
  });

  test("the agent's reply goes out threaded; the requester's answer lands on the ticket", async () => {
    test.setTimeout(TWO_MINUTES + 30_000);
    await alex.goto(`/tickets/${key}`);
    const box = alex.getByTestId("reply-box");
    await box.getByRole("textbox", { name: "Reply" }).fill("Which scanner profile do you pick?");
    await box.getByTestId("send-reply").click();
    await expect(alex.getByTestId("reply").last()).toContainText("Which scanner profile");

    let reply: Sent | undefined;
    await expect(async () => {
      reply = (await sent()).find((m) => m.subject.startsWith(`Re: [${key}]`));
      expect(reply).toBeTruthy();
    }).toPass({ timeout: 60_000 });
    expect(reply!.subject).toBe(`Re: [${key}] ${subject}`);
    expect(reply!.to).toEqual(["requester@ithub.test"]);
    expect(reply!.inReplyTo).toBe(firstMessageId);
    expect(reply!.html).toContain("Which scanner profile do you pick?");
    // Before it, the requester got the "we've received it" email with the key to reply on.
    expect((await sent()).find((m) => m.subject === `[${key}] ${subject}`)?.html).toContain(
      "We've received your ticket",
    );

    // The requester answers from Outlook: quoted history below their text.
    await deliver({
      from: { name: "Riley Requester", address: "requester@ithub.test" },
      subject: `RE: [${key}] ${subject}`,
      inReplyTo: reply!.messageId,
      references: `${firstMessageId} ${reply!.messageId}`,
      html: `<div>The "Scan to me" one.</div><div id="appendonsend"></div><hr><div id="divRplyFwdMsg"><b>From:</b> IT Hub<br><b>Sent:</b> today<br><b>Subject:</b> RE: [${key}]</div><div>Which scanner profile do you pick?</div>`,
    });
    await expect(async () => {
      await alex.goto(`/tickets/${key}`);
      await expect(alex.getByTestId("reply").last()).toContainText('The "Scan to me" one.', { timeout: 1_000 });
    }).toPass({ timeout: TWO_MINUTES, intervals: [2_000] });
    await expect(alex.getByTestId("reply").last()).not.toContainText("Which scanner profile");

    // Both emails were filed into the "IT Hub" folder.
    const folders = (await (await fetch(`${GRAPH}/_test/folders`)).json()) as Record<
      string,
      Array<{ displayName: string; count: number }>
    >;
    expect(folders[E2E_MAILBOX]).toEqual(
      expect.arrayContaining([
        { displayName: "Inbox", count: 0 },
        { displayName: "IT Hub", count: 2 },
      ]),
    );
  });

  test("mail from a stranger waits in email review; an agent discards it", async () => {
    test.setTimeout(TWO_MINUTES + 30_000);
    await deliver({
      from: { address: "sales@toner-deals.example" },
      subject: "Great prices on toner",
      text: "Buy now",
    });
    // Intake records each email first ("Not processed yet."), then decides: wait for the decision.
    const item = alex.getByTestId("review-item").filter({ hasText: "Great prices on toner" });
    await expect(async () => {
      await alex.goto("/tickets/email-review");
      await expect(item.getByTestId("review-reason")).toContainText("isn't in IT Hub", { timeout: 1_000 });
    }).toPass({ timeout: TWO_MINUTES, intervals: [2_000] });
    await item.getByRole("button", { name: "Discard" }).click();
    await expect(alex.getByTestId("review-item").filter({ hasText: "Great prices on toner" })).toHaveCount(0);
  });

  test("another mail server: IMAP and SMTP details are saved, the password never shown, and checked", async () => {
    // With GreenMail running (IMAP_TEST_HOST, as in CI) the check talks to a real mail server.
    const host = process.env.IMAP_TEST_HOST;
    await ada.goto("/admin/email");
    await ada.getByTestId("connection-imap").check();
    const form = ada.getByRole("form", { name: "Mail server" });
    await form
      .getByLabel("Server")
      .first()
      .fill(host ?? "imap.example.net");
    if (host) {
      await form.getByLabel("Security").first().selectOption("none");
      await form.getByLabel("Port").first().fill("3143");
    }
    await form.getByLabel("Username").first().fill(E2E_MAILBOX);
    await form.getByLabel("Password", { exact: true }).fill(host ? "mail-secret" : "not-shown-again");
    await form
      .getByLabel("Server")
      .nth(1)
      .fill(host ?? "smtp.example.net");
    if (host) {
      await form.getByLabel("Security").nth(1).selectOption("none");
      await form.getByLabel("Port").nth(1).fill("3025");
    }
    await form.getByTestId("save-mail-server").click();
    await expect(ada.getByText("Another mail server (IMAP and SMTP) · in use")).toBeVisible();
    await expect(form.getByLabel("Password", { exact: true })).toHaveValue("");
    await expect(form.getByText("Saved. Leave empty to keep it.")).toBeVisible();
    expect(await ada.content()).not.toContain(host ? "mail-secret" : "not-shown-again");
    if (host) {
      await ada.getByTestId("check-mailbox").click();
      const checks = ada.getByTestId("mailbox-checks");
      await expect(checks.locator('li[data-status="ok"]')).toHaveCount(3);
      await expect(checks).toContainText("IT Hub can sign in to the SMTP server to send");
      await ada.screenshot({ path: "test-results/email-imap.png", fullPage: true });
    }
    // Back to signing in (still signed in from the first test).
    await ada.getByTestId("connection-signin").check();
    await ada.getByRole("button", { name: "Use this" }).click();
    await expect(ada.getByText("Sign in to the mailbox (Microsoft 365) (recommended) · in use")).toBeVisible();
  });
});
