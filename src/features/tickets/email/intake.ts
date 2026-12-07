import "server-only";
import { z } from "zod";
import { sanitizeHtml } from "@/features/docs/content/sanitize";
import {
  type GraphAttachment,
  type MailClient as GraphMailClient,
  type GraphMessage,
} from "@/features/integrations/entra/mail";
import { systemActor, type Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { loadActor } from "@/server/load-actor";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import { getSetting } from "@/server/settings";
import type { EmailStatus } from "@/generated/prisma/enums";
import { uploadTicketFile } from "../service/files";
import { createMailClient } from "./connection";
import { accessOf, addComment, createTicket, isInternalRecord } from "../service/tickets";
import { parseTicketKey } from "../state-machines";
import { htmlToText } from "../text";
import {
  cleanEmailHtml,
  domainOf,
  header,
  messageIds,
  skipReason,
  textToHtml,
  ticketKeyInSubject,
  titleFromSubject,
  type Header,
} from "./parse";

/**
 * Email intake (PLAN.md §10.2): every poll reads what's new in the help desk mailbox's Inbox, turns
 * each message into a ticket, a reply on one, the review queue, or a skip (recorded with the
 * reason), then files it into the "IT Hub" folder. Runs in the worker; off until an Admin turns
 * email on (proposal B), and then only for mail that arrived after that.
 */

export const IT_HUB_FOLDER = "IT Hub";
const STATE_KEY = "email.intake";
/** Loop guard: more than this many messages an hour from one sender go to the review queue. */
export const LOOP_LIMIT = 20;

const IntakeState = z.object({
  /** When intake was turned on: older mail is never read. */
  since: z.string(),
  deltaLink: z.string().nullish(),
  folderId: z.string().nullish(),
  lastPollAt: z.string().nullish(),
  lastError: z.string().nullish(),
  lastErrorAt: z.string().nullish(),
});
export type IntakeState = z.infer<typeof IntakeState>;

export async function loadIntakeState(): Promise<IntakeState | null> {
  const row = await db.systemState.findUnique({ where: { key: STATE_KEY } });
  const parsed = IntakeState.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

async function saveIntakeState(state: IntakeState) {
  await db.systemState.upsert({
    where: { key: STATE_KEY },
    create: { key: STATE_KEY, value: state },
    update: { value: state },
  });
}

/** Called when email is turned on (or the mailbox changes): start from now, with no backlog. */
export async function restartIntake(now = new Date()) {
  await saveIntakeState({ since: now.toISOString() });
}

export interface PollResult {
  skipped?: "off";
  processed: number;
  outcomes: Partial<Record<EmailStatus, number>>;
}

/** One poll of the mailbox. The worker runs it every EMAIL_POLL_SECONDS. */
export async function pollMailbox(opts: { client?: GraphMailClient; now?: Date } = {}): Promise<PollResult> {
  const [enabled, mailbox] = await Promise.all([getSetting("email.enabled"), getSetting("email.mailbox")]);
  if (!enabled || !mailbox) return { skipped: "off", processed: 0, outcomes: {} };
  const now = opts.now ?? new Date();
  let state = (await loadIntakeState()) ?? { since: now.toISOString() };
  const result: PollResult = { processed: 0, outcomes: {} };
  let owned: GraphMailClient | undefined;
  try {
    const client = opts.client ?? (owned = await createMailClient());
    const folderId = state.folderId ?? (await client.ensureFolder(mailbox, IT_HUB_FOLDER));
    state = { ...state, folderId };
    let link = state.deltaLink ?? null;
    for (let pages = 0; pages < 20; pages++) {
      const page = await client.inboxDelta(mailbox, link, new Date(state.since));
      for (const id of page.ids) {
        const status = await takeIn(client, mailbox, id, folderId);
        if (status) {
          result.processed++;
          result.outcomes[status] = (result.outcomes[status] ?? 0) + 1;
        }
      }
      if (page.deltaLink) {
        link = page.deltaLink;
        break;
      }
      link = page.nextLink ?? null;
      if (!link) break;
    }
    await saveIntakeState({ ...state, deltaLink: link, lastPollAt: now.toISOString(), lastError: null });
    return result;
  } catch (err) {
    await saveIntakeState({
      ...state,
      lastError: err instanceof Error ? err.message.slice(0, 500) : "Unknown error",
      lastErrorAt: now.toISOString(),
    });
    throw err;
  } finally {
    await owned?.close?.();
  }
}

// ─────────────────────────────────────────────── One message

const addressOf = (r: GraphMessage["from"]) => r?.emailAddress.address?.trim().toLowerCase() ?? "";

/** The headers worth keeping (threading and why it was skipped), not all of them. */
const KEPT_HEADERS = ["message-id", "in-reply-to", "references", "auto-submitted", "x-auto-response-suppress"];

/**
 * Takes one message in. Recorded first (as "review queue, not processed yet"), so a crash part-way
 * leaves it in front of a person instead of making a second ticket on the next poll.
 */
async function takeIn(
  client: GraphMailClient,
  mailbox: string,
  id: string,
  folderId: string,
): Promise<EmailStatus | null> {
  if (await db.emailMessage.findUnique({ where: { graphMessageId: id } })) return null;
  const m = await client.getMessage(mailbox, id);
  if (!m) return null;

  const from = addressOf(m.from ?? m.sender);
  const headers: Header[] = m.internetMessageHeaders ?? [];
  const subject = m.subject ?? "";
  const rawHtml = m.body?.contentType.toLowerCase() === "html" ? m.body.content : textToHtml(m.body?.content ?? "");
  // Recorded once: a second poll running at the same time finds the row and leaves it.
  const record = await db.emailMessage
    .create({
      data: {
        direction: "INBOUND",
        status: "REVIEW_QUEUE",
        reason: "Not processed yet.",
        graphMessageId: id,
        internetMessageId: m.internetMessageId ?? header(headers, "Message-ID"),
        inReplyTo: header(headers, "In-Reply-To"),
        references: header(headers, "References"),
        conversationId: m.conversationId ?? null,
        fromAddress: from || "(unknown)",
        toAddresses: (m.toRecipients ?? []).map(addressOf).filter(Boolean),
        ccAddresses: (m.ccRecipients ?? []).map(addressOf).filter(Boolean),
        subject: subject.slice(0, 500),
        receivedAt: m.receivedDateTime ? new Date(m.receivedDateTime) : new Date(),
        headers: Object.fromEntries(
          headers
            .filter((h) => KEPT_HEADERS.includes(h.name.toLowerCase()))
            .map((h) => [h.name, h.value.slice(0, 2000)]),
        ),
      },
    })
    .catch((err: unknown) => {
      if ((err as { code?: string }).code === "P2002") return null;
      throw err;
    });
  if (!record) return null;

  let outcome: { status: EmailStatus; reason?: string | null };
  try {
    outcome = await decide(client, mailbox, m, record.id, { from, subject, headers, rawHtml });
  } catch (err) {
    logger.warn({ err, emailId: record.id }, "email intake: message left in the review queue");
    outcome = { status: "REVIEW_QUEUE", reason: `Couldn't be taken in: ${err instanceof Error ? err.message : err}` };
  }
  await db.emailMessage.update({
    where: { id: record.id },
    data: { status: outcome.status, reason: outcome.reason ?? null },
  });
  try {
    await client.moveMessage(mailbox, id, folderId);
  } catch (err) {
    logger.warn({ err, emailId: record.id }, "email intake: couldn't file the message into the IT Hub folder");
  }
  return outcome.status;
}

async function decide(
  client: GraphMailClient,
  mailbox: string,
  m: GraphMessage,
  recordId: string,
  e: { from: string; subject: string; headers: Header[]; rawHtml: string },
): Promise<{ status: EmailStatus; reason?: string | null }> {
  const skip = skipReason(e, mailbox);
  if (skip) {
    await db.emailMessage.update({
      where: { id: recordId },
      data: { bodyText: htmlToText(sanitizeHtml(e.rawHtml)).slice(0, 5000) },
    });
    return skip;
  }

  // Loop guard: one sender flooding the mailbox (an auto-responder we didn't recognize).
  const lastHour = await db.emailMessage.count({
    where: { direction: "INBOUND", fromAddress: e.from, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
  });
  const ticket = await threadOf(m, e.subject, e.headers);
  const sender = await senderOf(client, e.from);
  const actor = sender ? await loadActor(sender.id) : null;
  const flooding = lastHour > LOOP_LIMIT;
  const mayReply = !!ticket && !!actor && (can(actor, "tickets.work") || can(actor, "ticket.reply", accessOf(ticket)));

  // Files: stored and scanned now; inline images point at them. A reply's files belong to its
  // author (who adds them to the ticket); everything else is held by the system.
  const owner = mayReply && !flooding ? actor! : systemActor();
  const { html, attachmentIds } = await storeAttachments(client, mailbox, m, e.rawHtml, owner);
  const full = sanitizeHtml(html);
  const cleaned = cleanEmailHtml(full);
  const body = sanitizeHtml(cleaned.html);
  await db.emailMessage.update({
    where: { id: recordId },
    data: {
      bodyHtml: full,
      bodyText: htmlToText(full),
      bodyCut: cleaned.cut,
      attachmentIds,
      ticketId: ticket?.id ?? null,
    },
  });

  if (flooding) {
    return {
      status: "REVIEW_QUEUE",
      reason: `More than ${LOOP_LIMIT} emails in an hour from this sender (loop guard).`,
    };
  }

  if (ticket) {
    if (!actor) return { status: "REVIEW_QUEUE", reason: "A reply from someone who isn't in IT Hub." };
    if (!mayReply) return { status: "REVIEW_QUEUE", reason: "A reply from someone who isn't on the ticket." };
    if (isInternalRecord(ticket.type))
      return { status: "REVIEW_QUEUE", reason: "A reply to a problem or change, which take internal notes only." };
    const r = await addComment(
      actor,
      { ticketId: ticket.id, bodyHtml: body || "<p>(empty reply)</p>", visibility: "PUBLIC", attachmentIds },
      { channel: "EMAIL", emailMessageId: m.internetMessageId ?? undefined, graphMessageId: m.id },
    );
    await db.emailMessage.update({
      where: { id: recordId },
      data: { ticketId: r.ticketId, commentId: r.commentId || null },
    });
    return r.newTicket
      ? { status: "NEW_TICKET", reason: `A reply to a closed ticket: started ${r.newTicket.key}.` }
      : { status: "THREADED" };
  }

  if (!sender) return { status: "REVIEW_QUEUE", reason: "The sender isn't in IT Hub or the company directory." };
  const created = await createFromEmail(m, {
    requesterId: sender.id,
    title: titleFromSubject(e.subject),
    body,
    attachmentIds,
    mailbox,
  });
  await db.emailMessage.update({ where: { id: recordId }, data: { ticketId: created.id } });
  return { status: "NEW_TICKET" };
}

/** A new ticket from an email, as the system, for the sender; people copied become CC. */
export async function createFromEmail(
  m: Pick<GraphMessage, "ccRecipients" | "toRecipients" | "conversationId">,
  o: { requesterId: string; title: string; body: string; attachmentIds: string[]; mailbox: string; actor?: Actor },
) {
  const copied = [...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])]
    .map(addressOf)
    .filter((a) => a && a !== o.mailbox.toLowerCase());
  const known = copied.length
    ? await db.user.findMany({
        where: { email: { in: copied, mode: "insensitive" }, isActive: true, kind: { not: "SYSTEM" } },
        select: { id: true, email: true },
      })
    : [];
  const created = await createTicket(
    systemActor(),
    {
      title: o.title.length >= 3 ? o.title : `Email: ${o.title}`,
      descriptionHtml: o.body,
      requesterId: o.requesterId,
      ccUserIds: known
        .map((u) => u.id)
        .filter((id) => id !== o.requesterId)
        .slice(0, 20),
      attachmentIds: o.attachmentIds,
    },
    { channel: "EMAIL", requesterId: o.requesterId, emailConversationId: m.conversationId ?? undefined },
  );
  const knownEmails = new Set(known.map((u) => u.email.toLowerCase()));
  const external = [...new Set(copied.filter((a) => !knownEmails.has(a)))].slice(0, 20);
  if (external.length) {
    await mutate(systemActor(), async (tx) => {
      await tx.ticketParticipant.createMany({
        data: external.map((email) => ({ ticketId: created.id, email, role: "CC" as const })),
      });
      await audit(tx, {
        action: "ticket.cc",
        entityType: "ticket",
        entityId: created.id,
        summary: `Copied from the email: ${external.join(", ")}`,
      });
    });
  }
  return created;
}

// ─────────────────────────────────────────────── Threading

const TICKET_FOR_ACCESS = {
  participants: { select: { userId: true } },
  approvals: { select: { approverId: true, groupId: true } },
} as const;

/**
 * The ticket an email belongs to: the key in the subject; else a Message-ID it answers (mail we
 * sent or took in); else Graph's conversation id. Merged tickets lead to the one they went into.
 */
async function threadOf(m: GraphMessage, subject: string, headers: Header[]) {
  let id: string | null = null;
  const key = ticketKeyInSubject(subject);
  const k = key ? parseTicketKey(key) : null;
  if (k) id = (await db.ticket.findUnique({ where: { type_number: k }, select: { id: true } }))?.id ?? null;
  if (!id) {
    const ids = [...messageIds(header(headers, "In-Reply-To")), ...messageIds(header(headers, "References"))];
    if (ids.length) {
      const hit =
        (await db.emailMessage.findFirst({
          where: { internetMessageId: { in: ids }, ticketId: { not: null } },
          orderBy: { createdAt: "desc" },
          select: { ticketId: true },
        })) ??
        (await db.ticketComment.findFirst({ where: { emailMessageId: { in: ids } }, select: { ticketId: true } }));
      id = hit?.ticketId ?? null;
    }
  }
  if (!id && m.conversationId) {
    const hit =
      (await db.emailMessage.findFirst({
        where: { conversationId: m.conversationId, ticketId: { not: null } },
        orderBy: { createdAt: "desc" },
        select: { ticketId: true },
      })) ??
      (await db.ticket
        .findFirst({
          where: { emailConversationId: m.conversationId },
          orderBy: { createdAt: "desc" },
          select: { id: true },
        })
        .then((t) => (t ? { ticketId: t.id } : null)));
    id = hit?.ticketId ?? null;
  }
  for (let hops = 0; id && hops < 5; hops++) {
    const t = await db.ticket.findFirst({ where: { id, deletedAt: null }, include: TICKET_FOR_ACCESS });
    if (!t) return null;
    if (!t.mergedIntoId) return t;
    id = t.mergedIntoId;
  }
  return null;
}

// ─────────────────────────────────────────────── Senders

/**
 * The person behind an address: someone in IT Hub; else, for the company's domains, someone in
 * the directory (added now, as the nightly sync would); else nobody (the review queue).
 */
async function senderOf(client: GraphMailClient, address: string) {
  if (!address) return null;
  const known = await db.user.findFirst({
    where: { email: { equals: address, mode: "insensitive" }, isActive: true, kind: { not: "SYSTEM" } },
    select: { id: true },
  });
  if (known) return known;
  const domains = await getSetting("email.companyDomains");
  if (!domains.includes(domainOf(address))) return null;
  const u = await client.findUser(address);
  if (!u || u.accountEnabled === false || (u.userType ?? "Member") !== "Member") return null;
  const email = (u.mail ?? u.userPrincipalName ?? address).toLowerCase();
  return mutate(systemActor(), async (tx) => {
    const oid = u.id.toLowerCase();
    const existing = await tx.user.findFirst({ where: { OR: [{ entraObjectId: oid }, { email, kind: "ENTRA" }] } });
    if (existing) return { id: existing.id };
    const created = await tx.user.create({
      data: {
        kind: "ENTRA",
        entraObjectId: oid,
        email,
        name: u.displayName?.trim() || email,
        jobTitle: u.jobTitle ?? null,
        department: u.department ?? null,
        officeLocation: u.officeLocation ?? null,
        phone: u.businessPhones?.[0] ?? u.mobilePhone ?? null,
        lastSyncedAt: new Date(),
      },
    });
    await audit(tx, {
      action: "user.create",
      entityType: "user",
      entityId: created.id,
      summary: `Added ${created.name} from the directory (they emailed the help desk)`,
    });
    return { id: created.id };
  });
}

// ─────────────────────────────────────────────── Attachments

async function storeAttachments(
  client: GraphMailClient,
  mailbox: string,
  m: GraphMessage,
  html: string,
  owner: Actor,
): Promise<{ html: string; attachmentIds: string[] }> {
  if (!m.hasAttachments && !/\bcid:/i.test(html)) return { html, attachmentIds: [] };
  let files: GraphAttachment[] = [];
  files = await client.listAttachments(mailbox, m.id);
  const attachmentIds: string[] = [];
  let out = html;
  for (const f of files.slice(0, 20)) {
    const bytes = Buffer.from(f.contentBytes!, "base64");
    if (!bytes.length) continue;
    try {
      const up = await uploadTicketFile(owner, {
        file: new File([bytes], f.name || "attachment", { type: f.contentType || "application/octet-stream" }),
      });
      attachmentIds.push(up.id);
      if (f.contentId) {
        const cid = f.contentId.replace(/^<|>$/g, "");
        out = out.split(`cid:${cid}`).join(`/api/files/${up.id}`);
      }
    } catch (err) {
      // Too big or empty: the email still comes in; the file stays in the mailbox.
      logger.warn({ err, filename: f.name }, "email intake: attachment not stored");
    }
  }
  return { html: out, attachmentIds };
}
