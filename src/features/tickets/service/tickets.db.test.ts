import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/server/errors";
import { zonedInstant } from "../sla/business-time";
import { saveAssignmentGroup, saveCannedResponse } from "./config";
import { claimAttachments, assertTicketFileAccess } from "./files";
import { sweepSlaClocks } from "./sla";
import {
  addComment,
  autoCloseResolved,
  changeStatus,
  createTicket,
  mergeTickets,
  rateTicket,
  updateTicket,
} from "./tickets";
import { mutate } from "@/server/mutate";

/** A wall-clock time in New York (the Business hours calendar's zone). */
const ny = (date: string, time: string) => {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return zonedInstant(date, h * 60 + m, "America/New_York");
};
const MON_9 = ny("2026-12-07", "09:00");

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

const clocks = async (ticketId: string) => {
  const rows = await db.ticketSla.findMany({ where: { ticketId }, orderBy: { kind: "asc" } });
  return Object.fromEntries(rows.map((c) => [c.kind, c])) as Record<"RESPONSE" | "RESOLUTION", (typeof rows)[number]>;
};

let kim: Actor; // an employee
let pat: Actor; // another employee
let alex: Actor; // agent
let lee: Actor; // agent, team lead

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  kim = await person("kim");
  pat = await person("pat");
  alex = await person("alex", ["AGENT"]);
  lee = await person("lee", ["AGENT"]);
  const sd = await db.group.findFirstOrThrow({ where: { name: "Service Desk" } });
  await saveAssignmentGroup(testAdmin(), {
    id: sd.id,
    name: "Service Desk",
    teamLeadId: lee.userId,
    memberIds: [alex.userId, lee.userId],
  });
});

function testAdmin(): Actor {
  return {
    kind: "user",
    userId: "00000000-0000-7000-8000-000000000001",
    displayName: "admin",
    roles: ["REQUESTER", "ADMIN"],
    groupIds: [],
    principalKeys: principalKeysFor(["REQUESTER", "ADMIN"], []),
  };
}

describe("creating tickets", () => {
  it("an employee's incident: numbered, prioritised, routed to Service Desk, clocks started, the team told", async () => {
    const t = await createTicket(
      kim,
      { title: "Printer jammed", descriptionHtml: "<p>Tray 2 again</p>" },
      { now: MON_9 },
    );
    expect(t.key).toBe("INC-000001");
    const row = await db.ticket.findUniqueOrThrow({ where: { id: t.id }, include: { assignmentGroup: true } });
    expect(row).toMatchObject({ status: "NEW", impact: "LOW", urgency: "MEDIUM", priority: "P4", channel: "PORTAL" });
    expect(row.assignmentGroup?.name).toBe("Service Desk");
    expect(row.descriptionText).toBe("Tray 2 again");
    // P4: respond in 1 business day, resolve in 5 (decision 29), Mon–Fri 8–17 Eastern.
    const c = await clocks(t.id);
    expect(c.RESPONSE.dueAt).toEqual(ny("2026-12-08", "09:00"));
    expect(c.RESOLUTION.dueAt).toEqual(ny("2026-12-14", "09:00"));
    expect(row.responseDueAt).toEqual(c.RESPONSE.dueAt);
    expect(await db.notification.count({ where: { ticketId: t.id, event: "ticket.created" } })).toBe(2); // alex and lee
    expect(await db.auditEvent.count({ where: { action: "ticket.create", entityId: t.id } })).toBe(1);
  });

  it("employees can't set what IT decides, or see each other's tickets", async () => {
    await expect(createTicket(kim, { title: "Mine", impact: "HIGH" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createTicket(kim, { title: "Mine", requesterId: pat.userId })).rejects.toBeInstanceOf(ForbiddenError);
    const t = await createTicket(kim, { title: "Laptop slow" });
    await expect(addComment(pat, { ticketId: t.id, bodyHtml: "<p>me too</p>" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      addComment(kim, { ticketId: t.id, bodyHtml: "<p>x</p>", visibility: "INTERNAL" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("quick-create by phone, solved on the call: resolved, both targets met, first-contact resolution", async () => {
    const t = await createTicket(
      alex,
      {
        title: "Password reset",
        requesterId: kim.userId,
        channel: "PHONE",
        impact: "LOW",
        urgency: "HIGH",
        resolvedOnFirstContact: { code: "Advice given", notes: "Reset in Entra, told her the rules." },
      },
      { now: MON_9 },
    );
    const row = await db.ticket.findUniqueOrThrow({ where: { id: t.id } });
    expect(row).toMatchObject({
      status: "RESOLVED",
      firstContactResolution: true,
      priority: "P3",
      assigneeId: alex.userId,
    });
    const c = await clocks(t.id);
    expect(c.RESPONSE.metAt).toEqual(MON_9);
    expect(c.RESOLUTION.metAt).toEqual(MON_9);
    expect(await db.notification.count({ where: { userId: kim.userId, event: "ticket.created_for_you" } })).toBe(1);
  });
});

describe("priority and SLA", () => {
  it("impact × urgency, recalculated from the start when an agent confirms the impact", async () => {
    const t = await createTicket(kim, { title: "Scale house PC down", urgency: "HIGH" }, { now: MON_9 });
    expect((await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).priority).toBe("P3");
    await updateTicket(alex, { id: t.id, impact: "MEDIUM" }, ny("2026-12-07", "09:20"));
    const row = await db.ticket.findUniqueOrThrow({ where: { id: t.id } });
    expect(row).toMatchObject({ priority: "P2", impactConfirmed: true });
    const c = await clocks(t.id);
    expect(c.RESPONSE.dueAt).toEqual(ny("2026-12-07", "10:00")); // P2: 1 business hour from 9:00
    expect(c.RESOLUTION.dueAt).toEqual(ny("2026-12-07", "17:00")); // 8 business hours
    expect(await db.slaEvent.count({ where: { ticketId: t.id, event: "RECALCULATED" } })).toBe(2);
  });

  it("Pending pauses the clocks; resuming moves the due time by the business time spent waiting", async () => {
    const t = await createTicket(kim, { title: "VPN drops" }, { now: MON_9 }); // P4, resolve by next Monday 9:00
    await changeStatus(alex, { id: t.id, status: "PENDING", pendingReason: "USER" }, ny("2026-12-07", "10:00"));
    let c = await clocks(t.id);
    expect(c.RESOLUTION.pausedAt).toEqual(ny("2026-12-07", "10:00"));
    expect(c.RESOLUTION.dueAt).toBeNull();
    expect(await db.notification.count({ where: { userId: kim.userId, event: "ticket.waiting_for_you" } })).toBe(1);

    // Kim answers Tuesday 10:00: one business day (540 min) of waiting; the ticket goes back to work.
    await addComment(kim, { ticketId: t.id, bodyHtml: "<p>Here's the log</p>" }, { now: ny("2026-12-08", "10:00") });
    const row = await db.ticket.findUniqueOrThrow({ where: { id: t.id } });
    expect(row.status).toBe("IN_PROGRESS");
    c = await clocks(t.id);
    expect(c.RESOLUTION.pausedAt).toBeNull();
    expect(c.RESOLUTION.pausedSeconds).toBe(540 * 60);
    expect(c.RESOLUTION.dueAt).toEqual(ny("2026-12-15", "09:00")); // one business day later than before
  });

  it("warns at 75% and alerts the assignee and team lead on a breach, once", async () => {
    const t = await createTicket(kim, { title: "Email down", urgency: "HIGH" }, { now: MON_9 });
    await updateTicket(alex, { id: t.id, impact: "HIGH", assigneeId: alex.userId }, MON_9); // P1: respond in 15 min, 24x7
    expect(await sweepSlaClocks(ny("2026-12-07", "09:05"))).toEqual({ warned: 0, breached: 0 });
    expect(await sweepSlaClocks(ny("2026-12-07", "09:12"))).toEqual({ warned: 1, breached: 0 }); // 75% of 15 min
    expect(await sweepSlaClocks(ny("2026-12-07", "09:16"))).toEqual({ warned: 0, breached: 1 });
    expect(await sweepSlaClocks(ny("2026-12-07", "09:30"))).toEqual({ warned: 0, breached: 0 });
    const breach = await db.notification.findMany({ where: { ticketId: t.id, event: "ticket.sla.breached" } });
    expect(breach.map((n) => n.userId).sort()).toEqual([alex.userId, lee.userId].sort());
    expect(breach[0]!.title).toBe("INC-000001 breached its response SLA");
    expect(await db.auditEvent.count({ where: { action: "ticket.sla.breached" } })).toBe(1);
    // Replying late still records the response, marked late.
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>On it</p>" }, { now: ny("2026-12-07", "09:40") });
    const met = await db.slaEvent.findFirstOrThrow({ where: { ticketId: t.id, kind: "RESPONSE", event: "MET" } });
    expect(met.details).toEqual({ late: true });
  });

  it("the first public reply from IT meets the response target; a note doesn't", async () => {
    const t = await createTicket(kim, { title: "New monitor" }, { now: MON_9 });
    await addComment(
      alex,
      { ticketId: t.id, bodyHtml: "<p>checking stock</p>", visibility: "INTERNAL" },
      { now: ny("2026-12-07", "09:10") },
    );
    expect((await clocks(t.id)).RESPONSE.metAt).toBeNull();
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>Ordered one</p>" }, { now: ny("2026-12-07", "09:30") });
    expect((await clocks(t.id)).RESPONSE.metAt).toEqual(ny("2026-12-07", "09:30"));
    expect(await db.notification.count({ where: { userId: kim.userId, event: "ticket.replied" } })).toBe(1);
  });
});

describe("resolving, reopening and closing", () => {
  it("needs a code and notes; a reply within 3 business days reopens; then it closes by itself", async () => {
    const t = await createTicket(kim, { title: "Outlook crashes" }, { now: MON_9 });
    await expect(changeStatus(alex, { id: t.id, status: "RESOLVED" }, MON_9)).rejects.toBeInstanceOf(BadRequestError);
    await expect(changeStatus(alex, { id: t.id, status: "CLOSED" }, MON_9)).rejects.toBeInstanceOf(ConflictError);
    await changeStatus(
      alex,
      { id: t.id, status: "RESOLVED", resolutionCode: "Fixed", resolutionNotes: "Repaired Office." },
      ny("2026-12-07", "11:00"),
    );
    expect((await clocks(t.id)).RESOLUTION.metAt).toEqual(ny("2026-12-07", "11:00"));

    await addComment(kim, { ticketId: t.id, bodyHtml: "<p>It crashed again</p>" }, { now: ny("2026-12-08", "09:00") });
    let row = await db.ticket.findUniqueOrThrow({ where: { id: t.id } });
    expect(row).toMatchObject({ status: "IN_PROGRESS", reopenCount: 1, resolvedAt: null });
    expect((await clocks(t.id)).RESOLUTION.metAt).toBeNull();

    await changeStatus(
      alex,
      { id: t.id, status: "RESOLVED", resolutionCode: "Fixed", resolutionNotes: "New profile." },
      ny("2026-12-08", "10:00"),
    );
    expect(await autoCloseResolved(ny("2026-12-10", "10:00"))).toBe(0); // 2 business days
    expect(await autoCloseResolved(ny("2026-12-11", "10:00"))).toBe(1); // 3 business days
    row = await db.ticket.findUniqueOrThrow({ where: { id: t.id } });
    expect(row.status).toBe("CLOSED");
    await rateTicket(kim, { ticketId: t.id, score: 5 }, ny("2026-12-11", "12:00"));
    expect((await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).csatScore).toBe(5);
    await expect(rateTicket(pat, { ticketId: t.id, score: 1 })).rejects.toBeInstanceOf(NotFoundError);

    // A reply after it closed starts a new ticket, linked to the old one (proposal G).
    const res = await addComment(
      kim,
      { ticketId: t.id, bodyHtml: "<p>Back again!</p>" },
      { now: ny("2026-12-14", "09:00") },
    );
    expect(res.newTicket?.key).toBe("INC-000002");
    const links = await db.ticketLink.findMany({ where: { fromTicketId: res.newTicket!.id } });
    expect(links).toMatchObject([{ toTicketId: t.id, kind: "RELATED" }]);
  });
});

describe("merging, macros and files", () => {
  it("merges duplicates into one ticket and copies their people on it", async () => {
    const a = await createTicket(kim, { title: "Internet down at Celina" }, { now: MON_9 });
    const b = await createTicket(pat, { title: "No internet" }, { now: MON_9 });
    await mergeTickets(alex, { targetId: a.id, sourceIds: [b.id] }, ny("2026-12-07", "09:30"));
    const src = await db.ticket.findUniqueOrThrow({ where: { id: b.id } });
    expect(src).toMatchObject({ status: "CLOSED", mergedIntoId: a.id, resolutionCode: "Duplicate" });
    expect((await db.ticketParticipant.findMany({ where: { ticketId: a.id } })).map((p) => p.userId)).toEqual([
      pat.userId,
    ]);
    // Pat now follows the merged ticket.
    await addComment(pat, { ticketId: a.id, bodyHtml: "<p>Still down here</p>" }, { now: ny("2026-12-07", "10:00") });
  });

  it("a canned response's macro sets the ticket to Pending", async () => {
    const canned = await saveCannedResponse(alex, {
      title: "Need a photo",
      bodyHtml: "<p>Could you send a photo?</p>",
      actions: [
        { field: "status", value: "PENDING" },
        { field: "pendingReason", value: "USER" },
      ],
    });
    const t = await createTicket(kim, { title: "Strange error" }, { now: MON_9 });
    await addComment(alex, { ticketId: t.id, bodyHtml: canned.bodyHtml, cannedResponseId: canned.id }, { now: MON_9 });
    expect(await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({
      status: "PENDING",
      pendingReason: "USER",
    });
    expect((await db.cannedResponse.findUniqueOrThrow({ where: { id: canned.id } })).usageCount).toBe(1);
  });

  it("files: only the uploader's own unclaimed files attach; internal-note files are for IT only", async () => {
    const mk = (who: Actor) =>
      db.attachment.create({
        data: {
          kind: "FILE",
          storageKey: `k-${Math.random()}`,
          filename: "log.txt",
          contentType: "text/plain",
          sizeBytes: 1n,
          sha256: "x",
          uploadedById: who.userId,
        },
      });
    const mine = await mk(kim);
    const theirs = await mk(pat);
    await expect(assertTicketFileAccess(pat, mine)).rejects.toBeInstanceOf(NotFoundError);
    await expect(createTicket(kim, { title: "With someone else's file", attachmentIds: [theirs.id] })).rejects.toThrow(
      /couldn't be found/,
    );
    const t = await createTicket(kim, { title: "With a log", attachmentIds: [mine.id] });
    await assertTicketFileAccess(alex, { ...mine, ticketId: t.id, commentId: null });
    await expect(assertTicketFileAccess(pat, { ...mine, ticketId: t.id, commentId: null })).rejects.toBeInstanceOf(
      NotFoundError,
    );

    const secret = await mk(alex);
    const note = await addComment(alex, {
      ticketId: t.id,
      bodyHtml: "<p>admin password in the file</p>",
      visibility: "INTERNAL",
      attachmentIds: [secret.id],
    });
    const row = await db.attachment.findUniqueOrThrow({ where: { id: secret.id } });
    expect(row.commentId).toBe(note.commentId);
    await expect(assertTicketFileAccess(kim, row)).rejects.toBeInstanceOf(NotFoundError);
    await assertTicketFileAccess(lee, row);
    // claimAttachments can't take a file twice.
    await expect(mutate(alex, (tx) => claimAttachments(tx, alex, [secret.id], { ticketId: t.id }))).rejects.toThrow(
      /couldn't be found/,
    );
  });
});
