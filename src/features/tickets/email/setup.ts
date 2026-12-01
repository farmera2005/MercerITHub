import "server-only";
import { createGraphMailClient, type GraphMailClient } from "@/features/integrations/entra/mail";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { entraReady, loadEntraSettings } from "@/server/entra";
import { BadRequestError } from "@/server/errors";
import { mutate, unchanged } from "@/server/mutate";
import { getSetting, writeSetting } from "@/server/settings";
import { EmailSettingsInput, EmailSwitchInput } from "../schemas";
import { IT_HUB_FOLDER, loadIntakeState } from "./intake";
import { buildMime, domainOf } from "./parse";
import { randomUUID } from "node:crypto";

/**
 * Admin → Email and the setup wizard's Email step (PLAN.md §10.1 proposals A and B): the help desk
 * mailbox, the company's domains, the Exchange commands that scope IT Hub to that one mailbox, a
 * check that the scope works, and the switch that turns email on.
 */

const STATE_KEY = "email.intake";
/** The intake is healthy when it read the mailbox within this long. */
const STALE_MS = 5 * 60_000;

export async function getEmailSetup() {
  const [mailbox, companyDomains, enabled, entra, intake] = await Promise.all([
    getSetting("email.mailbox"),
    getSetting("email.companyDomains"),
    getSetting("email.enabled"),
    loadEntraSettings(),
    loadIntakeState(),
  ]);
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

/** Turns email on (reading and sending) or off. On: only mail that arrives from now (proposal B). */
export async function setEmailEnabled(actor: Actor, raw: EmailSwitchInput) {
  const input = EmailSwitchInput.parse(raw);
  const [mailbox, entra] = await Promise.all([getSetting("email.mailbox"), loadEntraSettings()]);
  if (input.enabled) {
    if (!mailbox) throw new BadRequestError("Enter the help desk mailbox first.");
    if (!entraReady(entra)) throw new BadRequestError("Set up Microsoft sign-in first: email uses the same app.");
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
 * Checks the Exchange scope: IT Hub can read the help desk mailbox and file into its folder, and
 * can't read other mailboxes (which would mean Mail permissions were granted in Entra instead).
 */
export async function checkMailbox(opts: { client?: GraphMailClient } = {}): Promise<MailboxCheck[]> {
  const out: MailboxCheck[] = [];
  const mailbox = await getSetting("email.mailbox");
  if (!entraReady(await loadEntraSettings())) {
    return [{ label: "Microsoft sign-in is set up", status: "fail", detail: "Email uses the same app registration." }];
  }
  if (!mailbox) return [{ label: "The help desk mailbox is entered", status: "fail" }];
  let client: GraphMailClient;
  try {
    client = opts.client ?? (await createGraphMailClient());
  } catch (err) {
    return [{ label: "IT Hub can get a Graph token", status: "fail", detail: (err as Error).message }];
  }

  try {
    const access = await client.inboxAccess(mailbox);
    if (access === "ok") out.push({ label: `IT Hub can read ${mailbox}`, status: "ok" });
    else {
      out.push({
        label: `IT Hub can read ${mailbox}`,
        status: "fail",
        detail:
          access === "missing"
            ? "Exchange doesn't know this mailbox. Check the address."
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
      detail: `${(err as Error).message}. It needs "Application Mail.ReadWrite", not only read.`,
    });
  }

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
  return out;
}

/** Sends a test email from the help desk mailbox to the signed-in Admin (checks Mail.Send). */
export async function sendTestEmail(actor: Actor, opts: { client?: GraphMailClient } = {}) {
  const mailbox = await getSetting("email.mailbox");
  if (!mailbox) throw new BadRequestError("Enter the help desk mailbox first.");
  const me = await db.user.findUnique({ where: { id: actor.userId }, select: { email: true } });
  if (!me?.email || me.email.endsWith(".invalid")) throw new BadRequestError("Your account has no email address.");
  const client = opts.client ?? (await createGraphMailClient());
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
