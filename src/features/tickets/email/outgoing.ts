import "server-only";
import { randomUUID } from "node:crypto";
import { createGraphMailClient, type GraphMailClient } from "@/features/integrations/entra/mail";
import { config } from "@/server/config";
import type { Tx } from "@/server/db";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { afterCommit } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { getSetting } from "@/server/settings";
import { plannedUrl } from "@/server/site";
import { htmlToText } from "../text";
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

/** The plain email around a message: what it's about, the message, a link, how to reply. */
export function renderTicketEmail(o: {
  key: string;
  title: string;
  /** One line above the message ("Alex Agent replied:"). */
  intro?: string | null;
  bodyHtml: string;
  link: string | null;
  appName: string;
}): { html: string; text: string } {
  const html = `<!doctype html><html><body style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1f2933;line-height:1.5">
<p style="color:#52606d;font-size:12px;margin:0 0 12px">${esc(o.key)} · ${esc(o.title)}</p>
${o.intro ? `<p style="margin:0 0 8px">${esc(o.intro)}</p>` : ""}
<div>${o.bodyHtml}</div>
${o.link ? `<p style="margin:20px 0"><a href="${esc(o.link)}" style="color:#1f6f43">Open ${esc(o.key)} in ${esc(o.appName)}</a></p>` : ""}
<p style="color:#7b8794;font-size:12px;margin-top:24px;border-top:1px solid #e4e7eb;padding-top:8px">Reply to this email to add to the ticket. Please keep [${esc(o.key)}] in the subject.</p>
</body></html>`;
  return { html, text: htmlToText(html) };
}

export interface TicketEmail {
  ticket: { id: string; key: string; title: string };
  to: string[];
  cc?: string[];
  intro?: string | null;
  bodyHtml: string;
  /** "Re: [INC-…] …" (a reply in the conversation) or "[INC-…] …" (news about the ticket). */
  reply?: boolean;
}

/**
 * Queues an email about a ticket, in the caller's transaction; the worker sends it. Nothing is
 * queued while email is off. Returns the queued message's id.
 */
export async function queueTicketEmail(tx: Tx, e: TicketEmail): Promise<string | null> {
  const mailbox = await emailOn();
  if (!mailbox) return null;
  const to = [...new Set(e.to.map((a) => a.toLowerCase()).filter((a) => a && a !== mailbox))];
  if (!to.length) return null;
  const cc = [...new Set((e.cc ?? []).map((a) => a.toLowerCase()))].filter((a) => a !== mailbox && !to.includes(a));

  // Threading: answer the latest message on the ticket, and carry the chain of Message-IDs.
  const thread = await tx.emailMessage.findMany({
    where: { ticketId: e.ticket.id, internetMessageId: { not: null }, status: { notIn: ["FAILED", "DISCARDED"] } },
    orderBy: { createdAt: "asc" },
    select: { internetMessageId: true },
  });
  const ids = thread.map((m) => m.internetMessageId!).slice(-10);
  const base = await plannedUrl();
  const { html, text } = renderTicketEmail({
    key: e.ticket.key,
    title: e.ticket.title,
    intro: e.intro,
    bodyHtml: e.bodyHtml,
    link: base ? `${base}/tickets/${e.ticket.key}` : null,
    appName: config().APP_NAME,
  });
  const row = await tx.emailMessage.create({
    data: {
      direction: "OUTBOUND",
      status: "QUEUED",
      internetMessageId: `<${randomUUID()}@${domainOf(mailbox)}>`,
      inReplyTo: ids.at(-1) ?? null,
      references: ids.length ? ids.join(" ") : null,
      fromAddress: mailbox,
      toAddresses: to,
      ccAddresses: cc,
      subject: subjectFor(e.ticket.key, e.ticket.title, { reply: e.reply && ids.length > 0 }),
      bodyHtml: html,
      bodyText: text,
      ticketId: e.ticket.id,
    },
  });
  afterCommit(() => enqueue("email", "send", { emailId: row.id }));
  return row.id;
}

/**
 * Sends one queued email (the worker's `email/send` job). A failure is retried by the queue; the
 * last attempt marks it FAILED with the reason, shown on Admin → Email.
 */
export async function sendQueuedEmail(
  emailId: string,
  opts: { client?: GraphMailClient; finalAttempt?: boolean } = {},
): Promise<"sent" | "skipped" | "failed"> {
  const m = await db.emailMessage.findUnique({ where: { id: emailId } });
  if (!m || m.direction !== "OUTBOUND" || m.status !== "QUEUED") return "skipped";
  const mailbox = await emailOn();
  if (!mailbox) {
    await db.emailMessage.update({ where: { id: m.id }, data: { status: "FAILED", reason: "Email was turned off." } });
    return "failed";
  }
  try {
    const client = opts.client ?? (await createGraphMailClient());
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
  }
}
