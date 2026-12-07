import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { purgeRecycleBin } from "@/worker/jobs/maintenance";
import { getTicketDetail, listTickets } from "./queries";
import { deleteTicket, deleteTickets, listDeletedTickets, restoreTicket } from "./recycle";
import { addComment, createTicket, linkTickets, mergeTickets } from "./tickets";

/** Deleting tickets (decision 12d): Admins only, 30 days in the recycle bin, then purged. */

async function person(name: string, roles: Role[] = []): Promise<Actor> {
  const u = await db.user.create({ data: { email: `${name}@example.com`, name, roles } });
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: u.id,
    displayName: name,
    roles: all,
    groupIds: [],
    principalKeys: principalKeysFor(all, []),
  };
}

const DAY = 86400_000;
let kim: Actor; // an employee
let alex: Actor; // agent
let ada: Actor; // Admin

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  kim = await person("kim");
  alex = await person("alex", ["AGENT"]);
  ada = await person("ada", ["ADMIN"]);
});

const open = (title: string) => createTicket(kim, { title, descriptionHtml: `<p>${title}</p>` });
const allKeys = async (actor: Actor) =>
  (await listTickets(actor, { queue: "all", status: "any" })).rows.map((r) => r.key);

describe("deleting a ticket", () => {
  it("an Admin's delete hides it everywhere and is audited; agents and requesters can't", async () => {
    const t = await open("Printer jammed");
    await expect(deleteTicket(alex, t.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteTicket(kim, t.id)).rejects.toBeInstanceOf(ForbiddenError);

    expect(await deleteTicket(ada, t.id)).toBe(t.key);
    const row = await db.ticket.findUniqueOrThrow({ where: { id: t.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.deletedById).toBe(ada.userId);
    expect(await allKeys(alex)).not.toContain(t.key);
    await expect(getTicketDetail(alex, t.key)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getTicketDetail(kim, t.key)).rejects.toBeInstanceOf(NotFoundError);
    await expect(addComment(kim, { ticketId: t.id, bodyHtml: "<p>any news?</p>" })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const ev = await db.auditEvent.findFirstOrThrow({ where: { action: "ticket.delete", entityId: t.id } });
    expect(ev).toMatchObject({ actorId: ada.userId, summary: `Deleted ${t.key}: Printer jammed` });

    // Already in the bin.
    await expect(deleteTicket(ada, t.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("several at once (the queue's bulk bar): one audit event each, already-deleted ones skipped", async () => {
    const a = await open("Ticket A");
    const b = await open("Ticket B");
    const c = await open("Ticket C");
    await deleteTicket(ada, c.id);
    expect(await deleteTickets(ada, [b.id, a.id, c.id])).toEqual([a.key, b.key]);
    expect(await db.auditEvent.count({ where: { action: "ticket.delete" } })).toBe(3);
    expect(await allKeys(ada)).toEqual([]);
    await expect(deleteTickets(alex, [a.id])).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("tickets that point at a deleted one no longer show it", async () => {
    const parent = await open("Outage");
    const child = await open("Can't print");
    const related = await open("Slow VPN");
    await db.ticket.update({ where: { id: child.id }, data: { parentId: parent.id } });
    await linkTickets(alex, { fromId: child.id, to: related.key, kind: "RELATED" });

    await deleteTickets(ada, [parent.id, related.id]);
    const d = await getTicketDetail(alex, child.key);
    expect(d.parent).toBeNull();
    expect(d.linksOut).toEqual([]);
    expect(d.linksIn).toEqual([]);

    await restoreTicket(ada, parent.id);
    expect((await getTicketDetail(alex, child.key)).parent?.id).toBe(parent.id);
    expect((await getTicketDetail(alex, parent.key)).children.map((x) => x.id)).toEqual([child.id]);
  });
});

describe("the recycle bin", () => {
  it("lists deleted tickets for Admins, with when they'll be purged; Restore brings one back as it was", async () => {
    const t = await open("Monitor flickers");
    const now = new Date("2026-12-07T15:00:00Z");
    await deleteTicket(ada, t.id, now);
    const [row, ...rest] = await listDeletedTickets(ada);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      id: t.id,
      key: t.key,
      title: "Monitor flickers",
      requester: "kim",
      deletedBy: "ada",
      deletedAt: now,
      purgeAt: new Date(now.getTime() + 30 * DAY),
    });
    await expect(listDeletedTickets(alex)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(restoreTicket(alex, t.id)).rejects.toBeInstanceOf(ForbiddenError);

    expect(await restoreTicket(ada, t.id)).toBe(t.key);
    expect(await listDeletedTickets(ada)).toEqual([]);
    expect(await allKeys(alex)).toContain(t.key);
    expect((await getTicketDetail(kim, t.key)).title).toBe("Monitor flickers");
    expect(await db.auditEvent.count({ where: { action: "ticket.restore", entityId: t.id } })).toBe(1);
    // Not in the bin any more.
    await expect(restoreTicket(ada, t.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("the nightly purge removes tickets deleted over 30 days ago, with their comments, emails and links", async () => {
    const old = await open("Old one");
    const recent = await open("Recent one");
    const other = await open("Still here");
    const merged = await open("Merged away");
    await addComment(kim, { ticketId: old.id, bodyHtml: "<p>Any news?</p>" });
    await addComment(alex, { ticketId: old.id, bodyHtml: "<p>Looking</p>", visibility: "INTERNAL" });
    const comment = await db.ticketComment.findFirstOrThrow({ where: { ticketId: old.id } });
    await linkTickets(alex, { fromId: other.id, to: old.key, kind: "RELATED" });
    await linkTickets(alex, { fromId: old.id, to: recent.key, kind: "CAUSED_BY" });
    await db.ticket.update({ where: { id: other.id }, data: { parentId: old.id } });
    await mergeTickets(alex, { targetId: old.id, sourceIds: [merged.id] });
    const file = await db.attachment.create({
      data: {
        kind: "FILE",
        storageKey: "tickets/log.txt",
        filename: "log.txt",
        contentType: "text/plain",
        sizeBytes: 10,
        sha256: "x",
        ticketId: old.id,
        commentId: comment.id,
      },
    });
    await db.emailMessage.create({
      data: {
        direction: "INBOUND",
        status: "THREADED",
        fromAddress: "kim@example.com",
        toAddresses: ["it@example.com"],
        ccAddresses: [],
        subject: `Re: [${old.key}] Old one`,
        ticketId: old.id,
      },
    });
    const call = await db.aiCallLog.create({
      data: { feature: "TRIAGE", provider: "ANTHROPIC", model: "m", latencyMs: 1, status: "OK", ticketId: old.id },
    });
    // Brought over from NinjaOne: the ticket's reference stays (so it isn't brought over again), the comment's goes.
    await db.externalRef.createMany({
      data: [
        { system: "ninjaone", externalType: "ticket", externalId: "77", entityType: "ticket", entityId: old.id },
        {
          system: "ninjaone",
          externalType: "comment",
          externalId: "77:1",
          entityType: "ticket_comment",
          entityId: comment.id,
        },
      ],
    });

    const now = new Date();
    await deleteTicket(ada, old.id, new Date(now.getTime() - 31 * DAY));
    await deleteTicket(ada, recent.id, new Date(now.getTime() - 29 * DAY));

    const result = await purgeRecycleBin(now);
    expect(result.tickets).toBe(1);
    expect(await db.ticket.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await db.ticketComment.count({ where: { ticketId: old.id } })).toBe(0);
    expect(await db.emailMessage.count({ where: { ticketId: old.id } })).toBe(0);
    expect(await db.ticketLink.count()).toBe(0);
    expect(await db.ticketSla.count({ where: { ticketId: old.id } })).toBe(0);
    // The file goes to the files job, which removes deleted attachments' files.
    expect(await db.attachment.findUniqueOrThrow({ where: { id: file.id } })).toMatchObject({
      ticketId: null,
      commentId: null,
      deletedAt: expect.any(Date),
    });
    expect((await db.aiCallLog.findUniqueOrThrow({ where: { id: call.id } })).ticketId).toBeNull();
    expect(await db.externalRef.findMany({ select: { entityType: true } })).toEqual([{ entityType: "ticket" }]);
    // Tickets that pointed at it carry on without it.
    expect(await db.ticket.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({
      parentId: null,
      deletedAt: null,
    });
    expect((await db.ticket.findUniqueOrThrow({ where: { id: merged.id } })).mergedIntoId).toBeNull();
    // Deleted 29 days ago: still restorable.
    expect((await listDeletedTickets(ada)).map((r) => r.key)).toEqual([recent.key]);
    const ev = await db.auditEvent.findFirstOrThrow({ where: { action: "recycle_bin.purge" } });
    expect(ev.after).toMatchObject({ tickets: 1 });
  });
});
