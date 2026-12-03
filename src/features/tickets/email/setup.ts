import "server-only";
import { createGraphMailClient, type MailClient } from "@/features/integrations/entra/mail";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { entraReady, loadEntraSettings } from "@/server/entra";
import { BadRequestError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import { invalidateSiteSettings, loadSiteSettings } from "@/server/site";
import { getSetting, getSettingFresh, writeSetting } from "@/server/settings";
import { resolveSecret, setStoredSecret } from "@/server/stored-secrets";
import { EmailConnectionInput, EmailSettingsInput, EmailSwitchInput } from "../schemas";
import {
  CONNECT_CALLBACK_PATH,
  createMailClient,
  MAIL_SCOPES,
  mailboxSignInBase,
  mailboxSignInElsewhere,
} from "./connection";
import { loadImapSettings, verifySmtp } from "./imap";
import { IT_HUB_FOLDER, loadIntakeState } from "./intake";
import { buildMime, domainOf } from "./parse";
import { randomUUID } from "node:crypto";

/**
 * Admin → Email and the setup wizard's Email step (PLAN.md §10.1 proposals A and B, decision 42):
 * the help desk mailbox, the company's domains, how IT Hub reaches the mailbox (signing in to it,
 * the app registration scoped by Exchange, or IMAP/SMTP), a check that it works, and the switch
 * that turns email on.
 */

const STATE_KEY = "email.intake";
/** The intake is healthy when it read the mailbox within this long. */
const STALE_MS = 5 * 60_000;

/**
 * `requestHeaders`: for the sign-in redirect URI before the site's own address is set, and whether
 * the mailbox sign-in happens at another address than this request's.
 */
export async function getEmailSetup(requestHeaders?: Headers) {
  invalidateSiteSettings(); // fresh: the redirect URI follows remote access as soon as it changes
  const [
    mailbox,
    companyDomains,
    enabled,
    entra,
    intake,
    connection,
    signin,
    imap,
    smtp,
    password,
    smtpPassword,
    site,
  ] = await Promise.all([
    getSetting("email.mailbox"),
    getSetting("email.companyDomains"),
    getSetting("email.enabled"),
    loadEntraSettings(),
    loadIntakeState(),
    getSettingFresh("email.connection"),
    getSettingFresh("email.signin"),
    getSetting("email.imap"),
    getSetting("email.smtp"),
    resolveSecret("email_password"),
    resolveSecret("email_smtp_password"),
    loadSiteSettings(),
  ]);
  const base = mailboxSignInBase(site, requestHeaders);
  const dayAgo = new Date(Date.now() - 24 * 3600_000);
  const [review, queued, failed, inLastDay, outLastDay] = await Promise.all([
    db.emailMessage.count({ where: { direction: "INBOUND", status: "REVIEW_QUEUE" } }),
    db.emailMessage.count({ where: { direction: "OUTBOUND", status: "QUEUED" } }),
    db.emailMessage.count({ where: { direction: "OUTBOUND", status: "FAILED", createdAt: { gt: dayAgo } } }),
    db.emailMessage.count({ where: { direction: "INBOUND", createdAt: { gt: dayAgo } } }),
    db.emailMessage.count({ where: { direction: "OUTBOUND", status: "SENT", createdAt: { gt: dayAgo } } }),
  ]);
  const lastFailure = failed
    ? await db.emailMessage.findFirst({
        where: { direction: "OUTBOUND", status: "FAILED" },
        orderBy: { createdAt: "desc" },
        select: { reason: true },
      })
    : null;
  return {
    mailbox,
    companyDomains,
    enabled,
    microsoftReady: entraReady(entra),
    clientId: entra.clientId ?? null,
    connection,
    signin: signin.account ? { account: signin.account, connectedAt: signin.connectedAt } : null,
    /**
     * For the app registration: add it as a Web redirect URI (signing in to the mailbox). At the
     * internet address while remote access is on, else the site's address (mailboxSignInBase).
     */
    signinRedirectUri: base ? new URL(CONNECT_CALLBACK_PATH, base).href : "",
    /** The mailbox sign-in happens at this other address: the button continues there. */
    signinElsewhere: requestHeaders ? mailboxSignInElsewhere(site, requestHeaders) : undefined,
    signinScopes: MAIL_SCOPES.split(" ").filter((x) => /^(Mail|User)\./.test(x) || x === "offline_access"),
    imap,
    smtp,
    passwordSet: !!password.value,
    passwordFromServer: password.source === "server",
    smtpPasswordSet: !!smtpPassword.value,
    pollSeconds: config().EMAIL_POLL_SECONDS,
    intake: intake
      ? {
          since: intake.since,
          lastPollAt: intake.lastPollAt ?? null,
          lastError: intake.lastError ?? null,
          lastErrorAt: intake.lastErrorAt ?? null,
        }
      : null,
    counts: { review, queued, failed, inLastDay, outLastDay },
    lastSendError: lastFailure?.reason ?? null,
  };
}
export type EmailSetupView = Awaited<ReturnType<typeof getEmailSetup>>;

export async function saveEmailSettings(actor: Actor, raw: EmailSettingsInput) {
  const input = EmailSettingsInput.parse(raw);
  const domains = input.companyDomains.length ? input.companyDomains : input.mailbox ? [domainOf(input.mailbox)] : [];
  return mutate(actor, async (tx) => {
    const before = await getSetting("email.mailbox");
    const changedBox = await writeSetting(tx, actor, "email.mailbox", input.mailbox);
    const changedDomains = await writeSetting(tx, actor, "email.companyDomains", domains);
    if (!changedBox && !changedDomains) return unchanged();
    if (changedBox) {
      // Another mailbox: start reading it from now, with its own folder.
      await tx.systemState.upsert({
        where: { key: STATE_KEY },
        create: { key: STATE_KEY, value: { since: new Date().toISOString() } },
        update: { value: { since: new Date().toISOString() } },
      });
      if (!input.mailbox) await writeSetting(tx, actor, "email.enabled", false);
      await audit(tx, {
        action: "email.mailbox",
        entityType: "setting",
        entityId: "email.mailbox",
        summary: `Help desk mailbox: ${before || "none"} → ${input.mailbox || "none"}`,
      });
    }
    return { mailbox: input.mailbox, companyDomains: domains };
  });
}

/**
 * How IT Hub reaches the mailbox (decision 42), and the mail server for IMAP/SMTP. Changing the
 * way in starts reading from now (the old place in the mailbox doesn't carry over).
 */
export async function saveEmailConnection(actor: Actor, raw: EmailConnectionInput) {
  const input = EmailConnectionInput.parse(raw);
  if (input.connection === "imap") {
    const hasPassword = !!input.password || !!(await resolveSecret("email_password")).value;
    if (!input.imap?.host || !input.imap.username) throw new BadRequestError("Enter the IMAP server and username.");
    if (!hasPassword) throw new BadRequestError("Enter the mailbox's password.");
    if (!input.smtp?.host) throw new BadRequestError("Enter the SMTP server, for sending.");
  }
  const before = await getSetting("email.connection");
  return mutate(actor, async (tx) => {
    let changed = await writeSetting(tx, actor, "email.connection", input.connection);
    if (input.imap) changed = (await writeSetting(tx, actor, "email.imap", input.imap)) || changed;
    if (input.smtp) changed = (await writeSetting(tx, actor, "email.smtp", input.smtp)) || changed;
    if (input.password) {
      await setStoredSecret(tx, actor, "email_password", input.password);
      changed = true;
    }
    if (input.smtpPassword) {
      await setStoredSecret(tx, actor, "email_smtp_password", input.smtpPassword);
      changed = true;
    }
    if (!changed) return unchanged();
    // The place in the mailbox carries over between the two Microsoft ways (both Graph), not to or from IMAP.
    if ((before === "imap") !== (input.connection === "imap")) {
      const state = { since: new Date().toISOString() };
      await tx.systemState.upsert({
        where: { key: STATE_KEY },
        create: { key: STATE_KEY, value: state },
        update: { value: state },
      });
    }
    return { connection: input.connection };
  });
}

/** Turns email on (reading and sending) or off. On: only mail that arrives from now (proposal B). */
export async function setEmailEnabled(actor: Actor, raw: EmailSwitchInput) {
  const input = EmailSwitchInput.parse(raw);
  const [mailbox, entra, connection, signin] = await Promise.all([
    getSetting("email.mailbox"),
    loadEntraSettings(),
    getSettingFresh("email.connection"),
    getSettingFresh("email.signin"),
  ]);
  if (input.enabled) {
    if (!mailbox) throw new BadRequestError("Enter the help desk mailbox first.");
    if (connection !== "imap" && !entraReady(entra))
      throw new BadRequestError("Set up Microsoft sign-in first: email uses the same app.");
    if (connection === "signin" && !signin.account)
      throw new BadRequestError("Sign in to the mailbox first (Sign in to the mailbox, above).");
    if (connection === "imap") {
      const { imap, smtp } = await loadImapSettings();
      if (!imap.host || !imap.username || !imap.password || !smtp.host)
        throw new BadRequestError("Enter the mail server's IMAP and SMTP details first.");
    }
    if (!input.ninjaOneStopped)
      throw new BadRequestError(
        "Confirm that NinjaOne no longer reads this mailbox: two systems reading it would make every email two tickets.",
      );
  }
  return mutate(actor, async (tx) => {
    if (!(await writeSetting(tx, actor, "email.enabled", input.enabled))) return unchanged();
    if (input.enabled) {
      const state = { since: new Date().toISOString() };
      await tx.systemState.upsert({
        where: { key: STATE_KEY },
        create: { key: STATE_KEY, value: state },
        update: { value: state },
      });
    }
    await audit(tx, {
      action: input.enabled ? "email.on" : "email.off",
      entityType: "setting",
      entityId: "email.enabled",
      summary: input.enabled ? `Email turned on for ${mailbox}` : "Email turned off",
    });
    return { enabled: input.enabled };
  });
}

export interface MailboxCheck {
  label: string;
  status: "ok" | "warn" | "fail";
  detail?: string;
}

/**
 * Checks the way in (decision 42): IT Hub can read the help desk mailbox and file into its
 * folder. For the app registration, also that it can't read other mailboxes (which would mean
 * Mail permissions were granted in Entra instead of the Exchange scope); for IMAP/SMTP, that the
 * SMTP server accepts the login.
 */
export async function checkMailbox(opts: { client?: MailClient } = {}): Promise<MailboxCheck[]> {
  const out: MailboxCheck[] = [];
  const [mailbox, connection, signin] = await Promise.all([
    getSetting("email.mailbox"),
    getSettingFresh("email.connection"),
    getSettingFresh("email.signin"),
  ]);
  if (connection !== "imap" && !entraReady(await loadEntraSettings())) {
    return [{ label: "Microsoft sign-in is set up", status: "fail", detail: "Email uses the same app registration." }];
  }
  if (!mailbox) return [{ label: "The help desk mailbox is entered", status: "fail" }];
  if (connection === "signin") {
    if (!signin.account)
      return [
        { label: "Someone has signed in to the mailbox", status: "fail", detail: "Click Sign in to the mailbox." },
      ];
    out.push({ label: `Signed in to Microsoft as ${signin.account}`, status: "ok" });
  }
  let client: MailClient;
  try {
    client = opts.client ?? (connection === "app" ? await createGraphMailClient() : await createMailClient());
  } catch (err) {
    out.push({
      label: connection === "imap" ? "The mail server is set up" : "IT Hub can get a Graph token",
      status: "fail",
      detail: (err as Error).message,
    });
    return out;
  }
  try {
    try {
      const access = await client.inboxAccess(mailbox);
      if (access === "ok") out.push({ label: `IT Hub can read ${mailbox}`, status: "ok" });
      else {
        out.push({
          label: `IT Hub can read ${mailbox}`,
          status: "fail",
          detail:
            connection === "imap"
              ? "The IMAP server refused the username or password."
              : access === "missing"
                ? "Exchange doesn't know this mailbox. Check the address."
                : connection === "signin"
                  ? `${signin.account} can't open this mailbox. Sign in as the mailbox, or give the account Full Access and Send As on it.`
                  : "Access denied. Run the Exchange commands below; a new role assignment can take up to 2 hours to apply.",
        });
        return out;
      }
    } catch (err) {
      out.push({ label: `IT Hub can read ${mailbox}`, status: "fail", detail: (err as Error).message });
      return out;
    }

    try {
      await client.ensureFolder(mailbox, IT_HUB_FOLDER);
      out.push({ label: `IT Hub can file mail into the "${IT_HUB_FOLDER}" folder`, status: "ok" });
    } catch (err) {
      out.push({
        label: `IT Hub can file mail into the "${IT_HUB_FOLDER}" folder`,
        status: "fail",
        detail:
          connection === "app"
            ? `${(err as Error).message}. It needs "Application Mail.ReadWrite", not only read.`
            : (err as Error).message,
      });
    }

    if (connection === "imap") {
      try {
        await verifySmtp((await loadImapSettings()).smtp);
        out.push({ label: "IT Hub can sign in to the SMTP server to send", status: "ok" });
      } catch (err) {
        out.push({
          label: "IT Hub can sign in to the SMTP server to send",
          status: "fail",
          detail: (err as Error).message,
        });
      }
    }

    if (connection === "app") {
      try {
        const others = await client.otherMailboxes(mailbox);
        if (!others.length) {
          out.push({
            label: "IT Hub can't read other mailboxes",
            status: "warn",
            detail: "No other mailbox was found to try.",
          });
        } else {
          const readable: string[] = [];
          for (const other of others) if ((await client.inboxAccess(other)) === "ok") readable.push(other);
          out.push(
            readable.length
              ? {
                  label: "IT Hub can't read other mailboxes",
                  status: "fail",
                  detail: `It can read ${readable.join(", ")}. Remove the Mail.* application permissions from the app registration in Entra (API permissions), so only the Exchange scope applies.`,
                }
              : { label: "IT Hub can't read other mailboxes", status: "ok", detail: `Tried ${others.length}.` },
          );
        }
      } catch (err) {
        out.push({ label: "IT Hub can't read other mailboxes", status: "warn", detail: (err as Error).message });
      }
    }
  } finally {
    if (!opts.client) await client.close?.();
  }
  return out;
}

/** Sends a test email from the help desk mailbox to the signed-in Admin (checks sending). */
export async function sendTestEmail(actor: Actor, opts: { client?: MailClient } = {}) {
  const mailbox = await getSetting("email.mailbox");
  if (!mailbox) throw new BadRequestError("Enter the help desk mailbox first.");
  const me = await db.user.findUnique({ where: { id: actor.userId }, select: { email: true } });
  if (!me?.email || me.email.endsWith(".invalid")) throw new BadRequestError("Your account has no email address.");
  const client = opts.client ?? (await createMailClient());
  try {
    await client.sendMime(
      mailbox,
      buildMime({
        from: { name: config().APP_NAME, address: mailbox },
        to: [{ address: me.email }],
        subject: `${config().APP_NAME}: test email`,
        html: `<p>This is a test from ${config().APP_NAME}. Email from the help desk mailbox works.</p>`,
        text: `This is a test from ${config().APP_NAME}. Email from the help desk mailbox works.`,
        messageId: `<${randomUUID()}@${domainOf(mailbox)}>`,
      }),
    );
  } finally {
    if (!opts.client) await client.close?.();
  }
  await mutate(actor, async (tx) => {
    await audit(tx, {
      action: "email.test",
      entityType: "setting",
      entityId: "email.mailbox",
      summary: `Test email sent to ${me.email}`,
    });
  });
  return { to: me.email };
}

/** `/api/health/deep`'s `email`: when email is on, the mailbox was read in the last 5 minutes. */
export async function emailHealth(now = Date.now()): Promise<{ status: "ok" | "degraded" | "down"; detail?: string }> {
  if (!(await getSetting("email.enabled"))) return { status: "ok", detail: "off" };
  const state = await loadIntakeState();
  const last = state?.lastPollAt ? Date.parse(state.lastPollAt) : NaN;
  const failed = await db.emailMessage.count({
    where: { direction: "OUTBOUND", status: "FAILED", createdAt: { gt: new Date(now - 24 * 3600_000) } },
  });
  if (!Number.isFinite(last)) {
    // Just turned on: give the first poll a few minutes.
    const since = state ? Date.parse(state.since) : NaN;
    return Number.isFinite(since) && now - since < STALE_MS
      ? { status: "ok", detail: "waiting for the first read" }
      : { status: "down", detail: state?.lastError ?? "the mailbox hasn't been read yet" };
  }
  const ageMin = Math.round((now - last) / 60_000);
  if (now - last > STALE_MS)
    return { status: "down", detail: `last read ${ageMin} min ago: ${state?.lastError ?? ""}`.trim() };
  if (failed) return { status: "degraded", detail: `${failed} email(s) couldn't be sent in the last 24 h` };
  return { status: "ok", detail: `last read ${ageMin} min ago` };
}
