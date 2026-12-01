import "server-only";
import { config } from "@/server/config";
import type { Tx } from "@/server/db";
import { getSetting } from "@/server/settings";
import { queueEmail, renderEmail } from "@/features/tickets/email/outgoing";

/**
 * The break-glass alert email (decision 8): every sign-in with the emergency account, and failed or
 * blocked attempts (at most one email per 15 minutes for those, so an attack doesn't flood the
 * inbox; every attempt is still audited and logged). Recipients: Admin → Settings.
 */
const FAILURE_KEY = "alerts.breakglass.lastFailureEmail";
const FAILURE_EVERY_MS = 15 * 60_000;

const WHAT: Record<string, string> = {
  login: "signed in",
  password_failed: "wrong password",
  totp_failed: "wrong authenticator code",
  blocked: "blocked: not from an allowed address",
};

export async function alertBreakGlass(tx: Tx, action: string, detail: Record<string, unknown>, now = new Date()) {
  if (!(action in WHAT) || action === "password_ok") return;
  const to = await getSetting("alerts.breakglassEmails");
  if (!to.length) return;
  if (action !== "login") {
    const last = await tx.systemState.findUnique({ where: { key: FAILURE_KEY } });
    const at = Date.parse(String((last?.value as { at?: string } | null)?.at ?? ""));
    if (Number.isFinite(at) && now.getTime() - at < FAILURE_EVERY_MS) return;
    await tx.systemState.upsert({
      where: { key: FAILURE_KEY },
      create: { key: FAILURE_KEY, value: { at: now.toISOString() } },
      update: { value: { at: now.toISOString() } },
    });
  }
  const who = typeof detail.username === "string" ? detail.username : "the break-glass account";
  const ip = typeof detail.ip === "string" ? detail.ip : "an unknown address";
  const subject =
    action === "login"
      ? `${config().APP_NAME}: break-glass sign-in (${who})`
      : `${config().APP_NAME}: failed break-glass sign-in (${who})`;
  const { html, text } = renderEmail({
    heading: config().APP_NAME,
    intro:
      action === "login"
        ? "Someone signed in with the emergency (break-glass) account."
        : "A sign-in with the emergency (break-glass) account failed.",
    bodyHtml: `<ul><li>Account: ${esc(who)}</li><li>What: ${WHAT[action]}</li><li>From: ${esc(ip)}</li><li>When: ${now.toUTCString()}</li></ul><p>If this wasn't planned, check the audit log (Admin → Audit log) and rotate the account's password and authenticator.</p>`,
    footer:
      action === "login" ? null : "Further failed attempts in the next 15 minutes are in the audit log, not emailed.",
  });
  await queueEmail(tx, { to, subject, html, text });
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
