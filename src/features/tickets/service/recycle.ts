import "server-only";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan, can } from "@/server/authz";
import { db, type Tx } from "@/server/db";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { queueTeamsTicketCard } from "@/features/integrations/teams/ticket-hooks";
import { ticketKey } from "../state-machines";

/**
 * Deleting tickets (decision 12d): Admins only. A deleted ticket goes to the recycle bin
 * (Admin → Recycle bin) for 30 days, hidden everywhere else (queues, the portal, search, AI,
 * email threading, reports), then the nightly job removes it for good (purgeTickets).
 */
export const TICKET_RECYCLE_DAYS = 30;

/** Puts tickets in the recycle bin, one audit event each. Returns the keys deleted; already-deleted ids are skipped. */
export async function deleteTickets(actor: Actor, ids: string[], now = new Date()): Promise<string[]> {
  if (!can(actor, "tickets.delete")) throw new ForbiddenError();
  return mutate(actor, async (tx) => {
    const rows = await tx.ticket.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, type: true, number: true, title: true },
      orderBy: { number: "asc" },
    });
    if (!rows.length) throw new NotFoundError("Ticket not found.");
    await tx.ticket.updateMany({
      where: { id: { in: rows.map((t) => t.id) } },
      data: { deletedAt: now, deletedById: actor.userId },
    });
    for (const t of rows) {
      await audit(tx, {
        action: "ticket.delete",
        entityType: "ticket",
        entityId: t.id,
        summary: `Deleted ${ticketKey(t)}: ${t.title}`,
      });
      queueTeamsTicketCard(t.id); // its Teams cards say it's gone
    }
    return rows.map(ticketKey);
  });
}

export async function deleteTicket(actor: Actor, id: string, now = new Date()) {
  const [key] = await deleteTickets(actor, [id], now);
  return key!;
}

/** Takes a ticket out of the recycle bin, as it was. */
export async function restoreTicket(actor: Actor, id: string) {
  if (!can(actor, "tickets.delete")) throw new ForbiddenError();
  return mutate(actor, async (tx) => {
    const t = await tx.ticket.findFirst({ where: { id, deletedAt: { not: null } } });
    if (!t) throw new NotFoundError("Ticket not found in the recycle bin.");
    await tx.ticket.update({ where: { id }, data: { deletedAt: null, deletedById: null } });
    await audit(tx, {
      action: "ticket.restore",
      entityType: "ticket",
      entityId: id,
      summary: `Restored ${ticketKey(t)}: ${t.title}`,
    });
    queueTeamsTicketCard(id);
    return ticketKey(t);
  });
}

/** Admin → Recycle bin: deleted tickets, newest first. */
export async function listDeletedTickets(actor: Actor) {
  assertCan(actor, "admin.recycleBin");
  const rows = await db.ticket.findMany({
    where: { deletedAt: { not: null } },
    orderBy: { deletedAt: "desc" },
    select: {
      id: true,
      type: true,
      number: true,
      title: true,
      deletedAt: true,
      deletedById: true,
      requester: { select: { name: true } },
    },
  });
  const userIds = [...new Set(rows.map((t) => t.deletedById).filter((x): x is string => !!x))];
  const users = new Map(
    (await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [
      u.id,
      u.name,
    ]),
  );
  return rows.map((t) => ({
    id: t.id,
    key: ticketKey(t),
    title: t.title,
    requester: t.requester?.name ?? null,
    deletedAt: t.deletedAt!,
    deletedBy: t.deletedById ? (users.get(t.deletedById) ?? "?") : "?",
    purgeAt: new Date(t.deletedAt!.getTime() + TICKET_RECYCLE_DAYS * 86400_000),
  }));
}

/**
 * Permanently deletes tickets that went into the recycle bin before `cutoff` (the nightly
 * recycle-bin purge, inside its transaction). Comments, emails, links and everything that
 * cascades go with them; attachment rows are marked deleted so the files job removes the files.
 * Tickets that pointed at one (parent, merged into) keep going without it. NinjaOne references
 * stay, so a purged ticket isn't brought over again.
 */
export async function purgeTickets(tx: Tx, cutoff: Date): Promise<number> {
  const rows = await tx.ticket.findMany({ where: { deletedAt: { lt: cutoff } }, select: { id: true } });
  const ids = rows.map((t) => t.id);
  if (!ids.length) return 0;
  await tx.ticket.updateMany({ where: { parentId: { in: ids } }, data: { parentId: null } });
  await tx.ticket.updateMany({ where: { mergedIntoId: { in: ids } }, data: { mergedIntoId: null } });
  await tx.ticketLink.deleteMany({ where: { OR: [{ fromTicketId: { in: ids } }, { toTicketId: { in: ids } }] } });
  const now = new Date();
  await tx.attachment.updateMany({ where: { ticketId: { in: ids }, deletedAt: null }, data: { deletedAt: now } });
  await tx.attachment.updateMany({ where: { ticketId: { in: ids } }, data: { ticketId: null, commentId: null } });
  await tx.emailMessage.deleteMany({ where: { ticketId: { in: ids } } });
  const comments = await tx.ticketComment.findMany({ where: { ticketId: { in: ids } }, select: { id: true } });
  await tx.externalRef.deleteMany({
    where: { entityType: "ticket_comment", entityId: { in: comments.map((c) => c.id) } },
  });
  await tx.ticketComment.deleteMany({ where: { ticketId: { in: ids } } });
  // History that outlives the ticket: deflection stats, Ask questions, AI usage.
  await tx.deflection.updateMany({ where: { ticketId: { in: ids } }, data: { ticketId: null } });
  await tx.askQuestion.updateMany({ where: { ticketId: { in: ids } }, data: { ticketId: null } });
  await tx.aiCallLog.updateMany({ where: { ticketId: { in: ids } }, data: { ticketId: null } });
  await tx.ticket.deleteMany({ where: { id: { in: ids } } });
  return ids.length;
}
