import "server-only";
import { randomUUID } from "node:crypto";
import type { MailClient } from "@/features/integrations/entra/mail";
import { config } from "@/server/config";
import type { Tx } from "@/server/db";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { afterCommit } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { getSetting } from "@/server/settings";
import { plannedUrl } from "@/server/site";
import { htmlToText } from "../text";
import { createMailClient } from "./connection";
import { buildMime, domainOf, subjectFor } from "./parse";

/**
 * Outgoing mail (PLAN.md §10.2): sent from the help desk mailbox through Graph, with the ticket
 * key in the subject and In-Reply-To / References set, so replies thread in Outlook and back into
 * IT Hub. Queued in the caller's transaction (an `email_messages` row), sent by the worker.
 */

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Whether IT Hub sends mail: email is on and the mailbox is set (Admin → Email). */
export async function emailOn(): Promise<string | null> {
  const [enabled, mailbox] = await Promise.all([getSetting("email.enabled"), getSetting("email.mailbox")]);
  return enabled && mailbox ? mailbox : null;
}

/** A button in an email (approve, rate): a plain link styled as a button. */
export interface EmailButton {
  label: string;
  href: string;
}

const button = (b: EmailButton) =>
  `<a href="${esc(b.href)}" style="display:inline-block;margin:0 6px 6px 0;padding:6px 14px;border-radius:6px;background:#1f6f43;color:#ffffff;text-decoration:none">${esc(b.label)}</a>`;

/** The plain email around a message: what it's about, the message, buttons, a link, a footer. */
export function renderEmail(o: {
  /** The small line on top ("INC-000123 · Printer jammed"). */
  heading: string;
  /** One line above the message ("Alex Agent replied:"). */
  intro?: string | null;
  bodyHtml: string;
  buttons?: EmailButton[];
  link?: { label: string; href: string } | null;
  footer?: string | null;
}): { html: string; text: string } {
  const html = `<!doctype html><html><body style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1f2933;line-height:1.5">
<p style="color:#52606d;font-size:12px;margin:0 0 12px">${esc(o.heading)}</p>
${o.intro ? `<p style="margin:0 0 8px">${esc(o.intro)}</p>` : ""}
<div>${o.bodyHtml}</div>
${o.buttons?.length ? `<p style="margin:16px 0">${o.buttons.map(button).join("")}</p>` : ""}
${o.link ? `<p style="margin:20px 0"><a href="${esc(o.link.href)}" style="color:#1f6f43">${esc(o.link.label)}</a></p>` : ""}
${o.footer ? `<p style="color:#7b8794;font-size:12px;margin-top:24px;border-top:1px solid #e4e7eb;padding-top:8px">${esc(o.footer)}</p>` : ""}
</body></html>`;
  return { html, text: htmlToText(html) };
}

/** An absolute link into IT Hub, or null while the site has no address yet. */
export async function absoluteUrl(path: string): Promise<string | null> {
  const base = await plannedUrl();
  return base ? `${base}${path}` : null;
}

const cleanList = (list: string[], mailbox: string, except: string[] = []) =>
  [...new Set(list.map((a) => a.trim().toLowerCase()))].filter(
    (a) => a && a !== mailbox && !a.endsWith(".invalid") && !except.includes(a),
  );

/**
 * Queues an email in the caller's transaction; the worker sends it from the help desk mailbox.
 * Nothing is queued while email is off. Returns the queued message's id.
 */
export async function queueEmail(
  tx: Tx,
  e: {
    to: string[];
    cc?: string[];
    subject: string;
    html: string;
    text: string;
    ticketId?: string | null;
    inReplyTo?: string | null;
    references?: string[];
  },
): Promise<string | null> {
  const mailbox = await emailOn();
  if (!mailbox) return null;
  const to = cleanList(e.to, mailbox);
  if (!to.length) return null;
  const row = await tx.emailMessage.create({
    data: {
      direction: "OUTBOUND",
      status: "QUEUED",
      internetMessageId: `<${randomUUID()}@${domainOf(mailbox)}>`,
      inReplyTo: e.inReplyTo ?? null,
      references: e.references?.length ? e.references.join(" ") : null,
      fromAddress: mailbox,
      toAddresses: to,
      ccAddresses: cleanList(e.cc ?? [], mailbox, to),
      subject: e.subject.slice(0, 250),
      bodyHtml: e.html,
      bodyText: e.text,
      ticketId: e.ticketId ?? null,
    },
  });
  afterCommit(() => enqueue("email", "send", { emailId: row.id }));
  return row.id;
}

export interface TicketEmail {
  ticket: { id: string; key: string; title: string };
  to: string[];
  cc?: string[];
  intro?: string | null;
  bodyHtml: string;
  buttons?: EmailButton[];
  /** "Re: [INC-…] …" (a reply in the conversation) or "[INC-…] …" (news about the ticket). */
  reply?: boolean;
}

/** An email about a ticket: the key in the subject, threaded on the ticket's earlier mail. */
export async function queueTicketEmail(tx: Tx, e: TicketEmail): Promise<string | null> {
  if (!(await emailOn())) return null;
  // Threading: answer the requester's latest email (else our latest), and carry the chain of
  // Message-IDs, so the conversation stays one thread in Outlook.
  const thread = await tx.emailMessage.findMany({
    where: { ticketId: e.ticket.id, internetMessageId: { not: null }, status: { notIn: ["FAILED", "DISCARDED"] } },
    orderBy: { createdAt: "asc" },
    select: { internetMessageId: true, direction: true },
  });
  const ids = thread.map((m) => m.internetMessageId!).slice(-10);
  const answering = thread.filter((m) => m.direction === "INBOUND").at(-1) ?? thread.at(-1);
  const link = await absoluteUrl(`/tickets/${e.ticket.key}`);
  const { html, text } = renderEmail({
    heading: `${e.ticket.key} · ${e.ticket.title}`,
    intro: e.intro,
    bodyHtml: e.bodyHtml,
    buttons: e.buttons,
    link: link ? { label: `Open ${e.ticket.key} in ${config().APP_NAME}`, href: link } : null,
    footer: `Reply to this email to add to the ticket. Please keep [${e.ticket.key}] in the subject.`,
  });
  return queueEmail(tx, {
    to: e.to,
    cc: e.cc,
    subject: subjectFor(e.ticket.key, e.ticket.title, { reply: e.reply && ids.length > 0 }),
    html,
    text,
    ticketId: e.ticket.id,
    inReplyTo: answering?.internetMessageId ?? null,
    references: ids,
  });
}

/**
 * Sends one queued email (the worker's `email/send` job). A failure is retried by the queue; the
 * last attempt marks it FAILED with the reason, shown on Admin → Email.
 */
export async function sendQueuedEmail(
  emailId: string,
  opts: { client?: MailClient; finalAttempt?: boolean } = {},
): Promise<"sent" | "skipped" | "failed"> {
  const m = await db.emailMessage.findUnique({ where: { id: emailId } });
  if (!m || m.direction !== "OUTBOUND" || m.status !== "QUEUED") return "skipped";
  const mailbox = await emailOn();
  if (!mailbox) {
    await db.emailMessage.update({ where: { id: m.id }, data: { status: "FAILED", reason: "Email was turned off." } });
    return "failed";
  }
  let owned: MailClient | undefined;
  try {
    const client = opts.client ?? (owned = await createMailClient());
    await client.sendMime(
      mailbox,
      buildMime({
        from: { name: config().APP_NAME, address: mailbox },
        to: m.toAddresses.map((address) => ({ address })),
        cc: m.ccAddresses.map((address) => ({ address })),
        subject: m.subject,
        html: m.bodyHtml ?? "",
        text: m.bodyText ?? "",
        messageId: m.internetMessageId!,
        inReplyTo: m.inReplyTo,
        references: m.references?.split(/\s+/).filter(Boolean),
      }),
    );
    await db.emailMessage.update({ where: { id: m.id }, data: { status: "SENT", reason: null } });
    return "sent";
  } catch (err) {
    const reason = err instanceof Error ? err.message.slice(0, 500) : "Unknown error";
    logger.warn({ err, emailId: m.id }, "sending an email failed");
    await db.emailMessage.update({
      where: { id: m.id },
      data: opts.finalAttempt ? { status: "FAILED", reason } : { reason },
    });
    if (opts.finalAttempt) return "failed";
    throw err;
  } finally {
    await owned?.close?.();
  }
}
