import "server-only";
import { sanitizeHtml } from "@/features/docs/content/sanitize";
import { systemActor, type Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { getSetting } from "@/server/settings";
import { ReviewInput } from "../schemas";
import { claimAttachments } from "../service/files";
import { findTicketId } from "../service/tickets";
import { ticketKey } from "../state-machines";
import { htmlToText } from "../text";
import { createFromEmail } from "./intake";
import { cleanEmailHtml, titleFromSubject } from "./parse";

/**
 * The email review queue (PLAN.md §10.2): mail from unknown senders, replies from people who
 * aren't on the ticket, and the loop guard's overflow. An agent turns each into a ticket, adds it
 * to a ticket, or discards it.
 */

function assertReviewer(actor: Actor) {
  if (!can(actor, "tickets.reviewEmail")) throw new ForbiddenError();
}

export async function listReviewQueue(actor: Actor) {
  assertReviewer(actor);
  const rows = await db.emailMessage.findMany({
    where: { direction: "INBOUND", status: "REVIEW_QUEUE" },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { ticket: { select: { type: true, number: true, title: true } } },
  });
  const known = await db.user.findMany({
    where: { email: { in: rows.map((r) => r.fromAddress), mode: "insensitive" }, isActive: true },
    select: { id: true, name: true, email: true },
  });
  return rows.map((r) => ({
    id: r.id,
    from: r.fromAddress,
    sender: known.find((u) => u.email.toLowerCase() === r.fromAddress.toLowerCase()) ?? null,
    subject: r.subject,
    preview: (r.bodyText ?? "").slice(0, 400),
    bodyHtml: r.bodyHtml,
    reason: r.reason,
    receivedAt: r.receivedAt ?? r.createdAt,
    attachments: r.attachmentIds.length,
    ticket: r.ticket ? { key: ticketKey(r.ticket), title: r.ticket.title } : null,
  }));
}

export async function reviewQueueCount() {
  return db.emailMessage.count({ where: { direction: "INBOUND", status: "REVIEW_QUEUE" } });
}

/** The full original of an email on a ticket (agents), for "show the whole email". */
export async function getEmailOriginal(actor: Actor, id: string) {
  if (!can(actor, "tickets.work")) throw new NotFoundError("Email not found.");
  const m = await db.emailMessage.findUnique({ where: { id } });
  if (!m) throw new NotFoundError("Email not found.");
  return m;
}

export async function reviewEmail(actor: Actor, raw: ReviewInput) {
  assertReviewer(actor);
  const input = ReviewInput.parse(raw);
  const m = await db.emailMessage.findUnique({ where: { id: input.id } });
  if (!m || m.direction !== "INBOUND") throw new NotFoundError("Email not found.");
  if (m.status !== "REVIEW_QUEUE") throw new ConflictError("Someone has already dealt with this email.");
  const done = (
    tx: Parameters<Parameters<typeof mutate>[1]>[0],
    status: "NEW_TICKET" | "THREADED" | "DISCARDED",
    ticketId?: string,
  ) =>
    tx.emailMessage.update({
      where: { id: m.id },
      data: { status, ticketId: ticketId ?? m.ticketId, reviewedById: actor.userId, reviewedAt: new Date() },
    });

  if (input.action === "discard") {
    return mutate(actor, async (tx) => {
      await done(tx, "DISCARDED");
      await audit(tx, {
        action: "email.discard",
        entityType: "email_message",
        entityId: m.id,
        summary: `Discarded an email from ${m.fromAddress}: ${m.subject}`,
      });
      return { status: "DISCARDED" as const };
    });
  }

  const body = sanitizeHtml(cleanEmailHtml(m.bodyHtml ?? "").html);

  if (input.action === "ticket") {
    const requester = await db.user.findFirst({ where: { id: input.requesterId, isActive: true } });
    if (!requester) throw new NotFoundError("Pick who the ticket is from.");
    const mailbox = await getSetting("email.mailbox");
    const created = await createFromEmail(
      {
        conversationId: m.conversationId,
        toRecipients: m.toAddresses.map((address) => ({ emailAddress: { address } })),
        ccRecipients: [m.fromAddress, ...m.ccAddresses]
          .filter((a) => a.toLowerCase() !== requester.email.toLowerCase())
          .map((address) => ({ emailAddress: { address } })),
      },
      { requesterId: requester.id, title: titleFromSubject(m.subject), body, attachmentIds: m.attachmentIds, mailbox },
    );
    await mutate(actor, async (tx) => {
      await done(tx, "NEW_TICKET", created.id);
      await audit(tx, {
        action: "email.review.ticket",
        entityType: "ticket",
        entityId: created.id,
        summary: `${created.key} from an email reviewed by ${actor.displayName}`,
      });
    });
    return { status: "NEW_TICKET" as const, key: created.key };
  }

  // Add to a ticket, as a public reply from the sender.
  const ticketId = await findTicketId(db, input.ticket);
  const t = ticketId ? await db.ticket.findFirst({ where: { id: ticketId, deletedAt: null } }) : null;
  if (!t) throw new NotFoundError(`There's no ticket ${input.ticket}.`);
  const sender = await db.user.findFirst({
    where: { email: { equals: m.fromAddress, mode: "insensitive" }, isActive: true, kind: { not: "SYSTEM" } },
    select: { id: true },
  });
  return mutate(actor, async (tx) => {
    const comment = await tx.ticketComment.create({
      data: {
        ticketId: t.id,
        authorId: sender?.id ?? null,
        authorEmail: m.fromAddress,
        visibility: "PUBLIC",
        channel: "EMAIL",
        bodyHtml: body,
        bodyText: htmlToText(body),
        emailMessageId: m.internetMessageId,
        createdAt: m.receivedAt ?? new Date(),
      },
    });
    await claimAttachments(tx, systemActor(), m.attachmentIds, { ticketId: t.id, commentId: comment.id });
    // Copy them on the ticket, so their next reply comes straight in.
    const already = await tx.ticketParticipant.findFirst({
      where: {
        ticketId: t.id,
        OR: [{ userId: sender?.id ?? "00000000-0000-0000-0000-000000000000" }, { email: m.fromAddress }],
      },
    });
    if (!already && sender?.id !== t.requesterId) {
      await tx.ticketParticipant.create({
        data: { ticketId: t.id, userId: sender?.id ?? null, email: sender ? null : m.fromAddress, role: "CC" },
      });
    }
    await tx.emailMessage.update({ where: { id: m.id }, data: { commentId: comment.id } });
    await done(tx, "THREADED", t.id);
    await audit(tx, {
      action: "email.review.reply",
      entityType: "ticket",
      entityId: t.id,
      summary: `Email from ${m.fromAddress} added to ${ticketKey(t)} by ${actor.displayName}`,
      after: { commentId: comment.id },
    });
    return { status: "THREADED" as const, key: ticketKey(t) };
  });
}
