import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { principalKeysFor, systemActor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { decrypt } from "@/server/crypto";
import { db } from "@/server/db";
import { invalidateEntraSettings } from "@/server/entra";
import { BadRequestError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, getSetting, writeSetting } from "@/server/settings";
import {
  createMailClient,
  finishMailboxSignIn,
  MailboxSignInError,
  resetMailboxToken,
  signOutMailbox,
  startMailboxSignIn,
} from "./connection";
import { loadIntakeState, pollMailbox } from "./intake";
import { checkMailbox, sendTestEmail } from "./setup";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

/** "Sign in to the mailbox" (decision 42) against the Graph stand-in. */
const PORT = 4521;
const URL_ = `http://localhost:${PORT}`;
const MAILBOX = "helpdesk@ithub.test";
let proc: ChildProcess;
let admin: Actor;

beforeAll(async () => {
  process.env.GRAPH_URL = URL_;
  process.env.ENTRA_LOGIN_URL = URL_;
  process.env.ENTRA_TENANT_ID = "11111111-2222-4333-8444-555555555555";
  process.env.ENTRA_CLIENT_ID = "ithub-dev";
  process.env.ENTRA_CLIENT_SECRET = "ithub-dev-secret";
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  resetConfigForTests();
  invalidateEntraSettings();
  proc = spawn(process.execPath, ["docker/dev/graph/server.mjs"], {
    env: { ...process.env, GRAPH_PORT: String(PORT), GRAPH_MAILBOXES: MAILBOX, GRAPH_FULL_ACCESS: "admin@ithub.test" },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`${URL_}/healthz`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) break;
    await new Promise((r) => setTimeout(r, 100));
  }
}, 30_000);
afterAll(() => proc?.kill());

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  invalidateEntraSettings();
  resetMailboxToken();
  await fetch(`${URL_}/_test/reset`, { method: "POST" });
  const u = await db.user.create({ data: { email: "ada@ithub.test", name: "Ada", roles: ["ADMIN"] } });
  admin = {
    kind: "user",
    userId: u.id,
    displayName: "Ada",
    roles: ["REQUESTER", "ADMIN"],
    groupIds: [],
    principalKeys: principalKeysFor(["REQUESTER", "ADMIN"], []),
  };
  await mutate(systemActor(), async (tx) => {
    await writeSetting(tx, systemActor(), "email.mailbox", MAILBOX);
    await writeSetting(tx, systemActor(), "email.companyDomains", ["ithub.test"]);
  });
  clearSettingsCache();
});

/** What the browser does: follow the sign-in URL to the stand-in, which sends the code back. */
async function signIn(as?: string) {
  if (as) await fetch(`${URL_}/_test/signin-as`, { method: "POST", body: JSON.stringify({ account: as }) });
  const { url, cookie } = await startMailboxSignIn(admin, {
    baseUrl: "https://ithub.example",
    returnTo: "/admin/email",
  });
  const res = await fetch(url, { redirect: "manual" });
  const back = new URL(res.headers.get("location")!);
  expect(back.pathname).toBe("/api/email/connect/callback");
  return { back, cookie };
}

const storedToken = async () => {
  const row = await db.storedSecret.findUnique({ where: { name: "email_refresh_token" } });
  return row ? decrypt(row.valueEncrypted) : null;
};

describe("signing in to the mailbox", () => {
  it("keeps the sign-in, encrypted, and IT Hub then reads and sends with it", async () => {
    const { back, cookie } = await signIn();
    const r = await finishMailboxSignIn(
      admin,
      { code: back.searchParams.get("code"), state: back.searchParams.get("state") },
      cookie,
    );
    expect(r).toEqual({ account: MAILBOX, returnTo: "/admin/email" });
    clearSettingsCache();
    expect(await getSetting("email.connection")).toBe("signin");
    expect((await getSetting("email.signin")).account).toBe(MAILBOX);
    const token = await storedToken();
    expect(token).toMatch(/^rt-/);
    const row = await db.storedSecret.findUniqueOrThrow({ where: { name: "email_refresh_token" } });
    expect(row.valueEncrypted).not.toContain(token!);
    expect(await db.auditEvent.count({ where: { action: "email.signin" } })).toBe(1);
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain(token!);

    // The checks pass, without the "other mailboxes" check (it's about app-wide permissions).
    const checks = await checkMailbox();
    expect(checks.map((c) => c.status)).toEqual(["ok", "ok", "ok"]);
    expect(checks[0]!.label).toContain(`Signed in to Microsoft as ${MAILBOX}`);

    // Reading: a new email becomes a ticket; the sender is looked up in the directory (User.Read.All).
    await mutate(systemActor(), (tx) => writeSetting(tx, systemActor(), "email.enabled", true));
    clearSettingsCache();
    await pollMailbox(); // first poll: from now
    await fetch(`${URL_}/_test/deliver`, {
      method: "POST",
      body: JSON.stringify({
        from: { name: "Nina Newhire", address: "nina@ithub.test" },
        subject: "Printer jam",
        text: "Help",
      }),
    });
    const result = await pollMailbox();
    expect(result.processed).toBe(1);
    expect(await db.ticket.count({ where: { title: "Printer jam" } })).toBe(1);

    // Sending.
    await sendTestEmail(admin);
    const sent = (await (await fetch(`${URL_}/_test/sent`)).json()) as Array<{ mailbox: string }>;
    expect(sent).toHaveLength(1);

    // The refresh token turned over when a new access token was needed.
    resetMailboxToken();
    await checkMailbox();
    expect(await storedToken()).not.toBe(token);
  });

  it("works for someone with Full Access, and refuses an account that can't open the mailbox", async () => {
    let s = await signIn("alex@ithub.test");
    await expect(
      finishMailboxSignIn(
        admin,
        { code: s.back.searchParams.get("code"), state: s.back.searchParams.get("state") },
        s.cookie,
      ),
    ).rejects.toThrow(/can't open helpdesk@ithub.test/);
    expect(await storedToken()).toBeNull();

    s = await signIn("admin@ithub.test");
    const r = await finishMailboxSignIn(
      admin,
      { code: s.back.searchParams.get("code"), state: s.back.searchParams.get("state") },
      s.cookie,
    );
    expect(r.account).toBe("admin@ithub.test");
  });

  it("refuses an answer that doesn't belong to this browser, or a cancelled sign-in", async () => {
    const { back, cookie } = await signIn();
    await expect(
      finishMailboxSignIn(admin, { code: back.searchParams.get("code"), state: "forged" }, cookie),
    ).rejects.toBeInstanceOf(BadRequestError);
    await expect(
      finishMailboxSignIn(admin, { code: back.searchParams.get("code"), state: back.searchParams.get("state") }, "x"),
    ).rejects.toThrow(/another browser/);
    await expect(
      finishMailboxSignIn(admin, { error: "access_denied", state: back.searchParams.get("state") }, cookie),
    ).rejects.toThrow(/cancelled/);
  });

  it("tells Admins once when the sign-in stops working, and email shows why", async () => {
    const { back, cookie } = await signIn();
    await finishMailboxSignIn(
      admin,
      { code: back.searchParams.get("code"), state: back.searchParams.get("state") },
      cookie,
    );
    await mutate(systemActor(), (tx) => writeSetting(tx, systemActor(), "email.enabled", true));
    clearSettingsCache();
    // A password change: Microsoft revokes the refresh token.
    await fetch(`${URL_}/_test/revoke`, { method: "POST" });
    resetMailboxToken();
    await expect(pollMailbox()).rejects.toBeInstanceOf(MailboxSignInError);
    expect((await loadIntakeState())?.lastError).toMatch(/sign in again under Admin → Email/);
    resetMailboxToken();
    await expect(pollMailbox()).rejects.toBeInstanceOf(MailboxSignInError);
    const notes = await db.notification.findMany({ where: { event: "email.signin_expired" } });
    expect(notes.map((n) => n.userId)).toEqual([admin.userId]); // once, to the Admin
  });

  it("signs out: the token is gone and nothing can read the mailbox", async () => {
    const { back, cookie } = await signIn();
    await finishMailboxSignIn(
      admin,
      { code: back.searchParams.get("code"), state: back.searchParams.get("state") },
      cookie,
    );
    await signOutMailbox(admin);
    clearSettingsCache();
    expect(await storedToken()).toBeNull();
    const client = await createMailClient();
    await expect(client.inboxAccess(MAILBOX)).rejects.toBeInstanceOf(MailboxSignInError);
  });
});
