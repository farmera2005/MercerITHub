import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { principalKeysFor, systemActor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";
import { IT_HUB_FOLDER, pollMailbox } from "./intake";
import { checkMailbox, sendTestEmail } from "./setup";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

/**
 * The help desk mailbox on a plain mail server (decision 42), against GreenMail:
 *   docker run -d -p 3025:3025 -p 3143:3143 -p 3993:3993 -p 3080:8080 \
 *     -e GREENMAIL_OPTS="-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 \
 *       -Dgreenmail.users=helpdesk:mail-secret@ithub.test,riley:riley-secret@ithub.test \
 *       -Dgreenmail.users.login=email" greenmail/standalone:2.1.5
 *   IMAP_TEST_HOST=localhost pnpm vitest run --project db src/features/tickets/email/imap
 * CI runs it with a GreenMail service.
 */
const HOST = process.env.IMAP_TEST_HOST;
const API = `http://${HOST}:3080`;
const MAILBOX = "helpdesk@ithub.test";

let admin: Actor;

async function configure(over: { password?: string; imapPort?: number; security?: "tls" | "none" } = {}) {
  const sys = systemActor();
  await mutate(sys, async (tx) => {
    await writeSetting(tx, sys, "email.mailbox", MAILBOX);
    await writeSetting(tx, sys, "email.connection", "imap");
    await writeSetting(tx, sys, "email.imap", {
      host: HOST!,
      port: over.imapPort ?? 3143,
      security: over.security ?? "none",
      username: MAILBOX,
    });
    await writeSetting(tx, sys, "email.smtp", { host: HOST!, port: 3025, security: "none", username: "" });
    await setStoredSecret(tx, sys, "email_password", over.password ?? "mail-secret");
  });
  clearSettingsCache();
}

/** Riley emails the help desk through SMTP. */
async function riley(subject: string, extra: Record<string, unknown> = {}) {
  const t = nodemailer.createTransport({ host: HOST, port: 3025, secure: false, ignoreTLS: true });
  const info = await t.sendMail({
    from: "Riley <riley@ithub.test>",
    to: MAILBOX,
    subject,
    text: "The scale house printer jams on every label.",
    ...extra,
  });
  t.close();
  return info.messageId;
}

/** Messages in a folder, as GreenMail holds them. */
async function count(user: string, password: string, folder: string) {
  const c = new ImapFlow({ host: HOST!, port: 3143, secure: false, auth: { user, pass: password }, logger: false });
  await c.connect();
  try {
    const s = await c.status(folder, { messages: true });
    return s ? (s.messages ?? 0) : 0;
  } catch {
    return 0;
  } finally {
    await c.logout();
  }
}

describe.skipIf(!HOST)("the mailbox over IMAP and SMTP", () => {
  beforeEach(async () => {
    process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
    resetConfigForTests();
    await resetDb();
    await ensureSystemUsers();
    await bootstrap();
    clearSettingsCache();
    await fetch(`${API}/api/mail/purge`, { method: "POST" });
    const u = await db.user.create({ data: { email: "ada@ithub.test", name: "Ada", roles: ["ADMIN"] } });
    admin = {
      kind: "user",
      userId: u.id,
      displayName: "Ada",
      roles: ["REQUESTER", "ADMIN"],
      groupIds: [],
      principalKeys: principalKeysFor(["REQUESTER", "ADMIN"], []),
    };
    await db.user.create({ data: { email: "riley@ithub.test", name: "Riley" } });
  });

  it("checks the login, the Inbox, the folder and SMTP; a wrong password says so", async () => {
    await configure();
    const checks = await checkMailbox();
    expect(checks.map((c) => [c.label, c.status])).toEqual([
      [`IT Hub can read ${MAILBOX}`, "ok"],
      [`IT Hub can file mail into the "${IT_HUB_FOLDER}" folder`, "ok"],
      ["IT Hub can sign in to the SMTP server to send", "ok"],
    ]);

    await configure({ password: "wrong" });
    const bad = await checkMailbox();
    expect(bad[0]).toMatchObject({ status: "fail" });
    expect(bad[0]!.detail).toMatch(/refused the username or password/);
  });

  it("says when the server's certificate isn't trusted", async () => {
    await configure({ imapPort: 3993, security: "tls" });
    const checks = await checkMailbox();
    expect(checks[0]).toMatchObject({ status: "fail" });
    expect(checks[0]!.detail).toMatch(/certificate isn't trusted/);
  });

  it("turns new mail into tickets, files it, threads replies, and sends from the mailbox", async () => {
    await configure();
    await mutate(systemActor(), (tx) => writeSetting(tx, systemActor(), "email.enabled", true));
    clearSettingsCache();
    expect(await pollMailbox()).toMatchObject({ processed: 0 }); // from now on

    await riley("Label printer jams", {
      attachments: [{ filename: "jam.txt", content: "photo of the jam" }],
    });
    const first = await pollMailbox();
    expect(first.processed).toBe(1);
    const t = await db.ticket.findFirstOrThrow({
      where: { title: "Label printer jams" },
      include: { attachments: true },
    });
    expect(t.attachments.map((a) => a.filename)).toContain("jam.txt");
    expect(await count(MAILBOX, "mail-secret", "INBOX")).toBe(0);
    expect(await count(MAILBOX, "mail-secret", IT_HUB_FOLDER)).toBe(1);

    // Nothing new: nothing taken in twice.
    expect((await pollMailbox()).processed).toBe(0);

    // A reply threads onto the ticket.
    const received = await db.emailMessage.findFirstOrThrow({ where: { direction: "INBOUND", ticketId: t.id } });
    expect(received.graphMessageId).toMatch(/^imap:\d+:\d+$/);
    await riley("Re: Label printer jams", {
      inReplyTo: received.internetMessageId!,
      references: received.internetMessageId!,
      text: "Still jamming after lunch.",
    });
    expect((await pollMailbox()).processed).toBe(1);
    expect(await db.ticket.count({ where: { title: { contains: "Label printer jams" } } })).toBe(1);
    expect(await db.ticketComment.count({ where: { ticketId: t.id, bodyText: { contains: "Still jamming" } } })).toBe(
      1,
    );

    // Sending: the test email reaches the Admin (GreenMail keeps a mailbox for any recipient).
    await sendTestEmail(admin);
    const inbox = (await (await fetch(`${API}/api/user/ada@ithub.test/messages/INBOX/`)).json()) as Array<{
      subject: string;
    }>;
    expect(inbox.map((m) => m.subject)).toEqual([expect.stringContaining("test email")]);
  });
});
