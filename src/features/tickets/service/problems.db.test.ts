import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "@/server/actor";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { BadRequestError, ConflictError, ForbiddenError } from "@/server/errors";
import { clearSettingsCache, getSetting } from "@/server/settings";
import { createProblem, linkIncident, markKnownError, unlinkIncident, updateProblemDetails } from "./problems";
import { addComment, changeStatus, createTicket } from "./tickets";

/** Problems (PLAN.md §13.1 G): raised from incidents, root cause and workaround, Known error, resolve. */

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

let kim: Actor; // an employee
let pat: Actor; // another employee
let alex: Actor; // agent
let ada: Actor; // Admin

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  kim = await person("kim");
  pat = await person("pat");
  alex = await person("alex", ["AGENT"]);
  ada = await person("ada", ["ADMIN"]);
});

const incident = (who: Actor, title: string) => createTicket(who, { title, descriptionHtml: `<p>${title}</p>` });

describe("raising a problem", () => {
  it("from incidents: the first one's title, each incident caused by it, assigned to the agent", async () => {
    const a = await incident(kim, "Outlook keeps asking for my password");
    const b = await incident(pat, "Password prompt in Outlook again");
    const p = await createProblem(alex, { incidentIds: [b.id, a.id] });
    expect(p.key).toMatch(/^PRB-\d{6}$/);
    const row = await db.ticket.findUniqueOrThrow({
      where: { id: p.id },
      include: { problemDetails: true, linksIn: true },
    });
    expect(row).toMatchObject({
      type: "PROBLEM",
      status: "NEW",
      title: "Outlook keeps asking for my password", // the first incident (by number)
      requesterId: alex.userId,
      assigneeId: alex.userId,
    });
    expect(row.descriptionText).toContain(a.key);
    expect(row.problemDetails).toMatchObject({ rootCause: null, workaround: null, knownErrorPageId: null });
    expect(row.linksIn.map((l) => [l.fromTicketId, l.kind]).sort()).toEqual(
      [
        [a.id, "CAUSED_BY"],
        [b.id, "CAUSED_BY"],
      ].sort(),
    );
    // IT's own record: no "we've received it" for the agent, no SLA clocks.
    expect(await db.notification.count({ where: { ticketId: p.id, event: "ticket.received" } })).toBe(0);
    expect(await db.ticketSla.count({ where: { ticketId: p.id } })).toBe(0);
    expect(await db.auditEvent.count({ where: { action: "problem.link", entityId: p.id } })).toBe(1);
  });

  it("agents only; incidents only; a blank one needs a title", async () => {
    const a = await incident(kim, "Scanner at Celina is offline");
    await expect(createProblem(kim, { incidentIds: [a.id] })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createTicket(kim, { type: "PROBLEM", title: "Not mine to raise" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const p = await createProblem(alex, { incidentIds: [], title: "Scanners drop off the network" });
    await expect(createProblem(alex, { incidentIds: [p.id] })).rejects.toBeInstanceOf(BadRequestError);
    await expect(createProblem(alex, { incidentIds: [] })).rejects.toBeInstanceOf(BadRequestError);
    // The new ticket form: a problem from scratch.
    const q = await createTicket(alex, { type: "PROBLEM", title: "VPN drops at 5 pm" });
    expect(await db.problemDetails.count({ where: { ticketId: q.id } })).toBe(1);
  });
});

describe("working a problem", () => {
  it("root cause and workaround are saved and audited; saving the same again writes nothing", async () => {
    const p = await createProblem(alex, { incidentIds: [], title: "VPN drops at 5 pm" });
    await updateProblemDetails(alex, { id: p.id, rootCause: "The firewall renews leases at 17:00.", workaround: "" });
    expect(await db.problemDetails.findUniqueOrThrow({ where: { ticketId: p.id } })).toMatchObject({
      rootCause: "The firewall renews leases at 17:00.",
      workaround: null,
    });
    await updateProblemDetails(alex, { id: p.id, rootCause: "The firewall renews leases at 17:00.", workaround: "" });
    const events = await db.auditEvent.findMany({ where: { action: "problem.update", entityId: p.id } });
    expect(events).toHaveLength(1);
    expect(events[0]!.summary).toBe(`${p.key}: root cause updated`);
    await expect(updateProblemDetails(kim, { id: p.id, rootCause: "x", workaround: "" })).rejects.toThrow();
  });

  it("incidents go on and come off; only incidents, once each", async () => {
    const p = await createProblem(alex, { incidentIds: [], title: "Label printers jam" });
    const a = await incident(kim, "Label printer jammed again");
    expect(await linkIncident(alex, { problemId: p.id, incident: a.key })).toEqual({ key: a.key });
    await expect(linkIncident(alex, { problemId: p.id, incident: a.key })).rejects.toBeInstanceOf(ConflictError);
    const other = await createProblem(alex, { incidentIds: [], title: "Another problem" });
    await expect(linkIncident(alex, { problemId: p.id, incident: other.key })).rejects.toBeInstanceOf(BadRequestError);
    await unlinkIncident(alex, { problemId: p.id, incidentId: a.id });
    expect(await db.ticketLink.count({ where: { toTicketId: p.id } })).toBe(0);
  });
});

describe("Known error", () => {
  it("needs a root cause or a workaround first", async () => {
    const p = await createProblem(alex, { incidentIds: [], title: "Label printers jam" });
    await expect(markKnownError(alex, { id: p.id })).rejects.toBeInstanceOf(BadRequestError);
    expect((await db.ticket.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("NEW");
  });

  it("makes the page from the Known Error template in the IT-only Known errors book; an agent's goes to review", async () => {
    const a = await incident(kim, "Outlook keeps asking for my password");
    const p = await createProblem(alex, { incidentIds: [a.id] });
    await updateProblemDetails(alex, {
      id: p.id,
      rootCause: "Modern authentication is off for older mailboxes.",
      workaround: "1. Close Outlook\n2. Sign in at office.com\n3. Open Outlook again",
    });
    const r = await changeStatus(alex, { id: p.id, status: "KNOWN_ERROR" }); // the status buttons go here too
    expect(r.status).toBe("KNOWN_ERROR");

    const d = await db.problemDetails.findUniqueOrThrow({ where: { ticketId: p.id } });
    expect(d.knownErrorPageId).toBeTruthy();
    expect(d.knownErrorAt).toBeInstanceOf(Date);
    const page = await db.page.findUniqueOrThrow({ where: { id: d.knownErrorPageId! }, include: { book: true } });
    expect(page.title).toBe("Outlook keeps asking for my password");
    expect(page.book.name).toBe("Known errors");
    expect(await getSetting("problems.knownErrorBookId")).toBe(page.bookId);
    // Decision 5: an agent's page goes to review, nothing is live yet.
    expect(page.publishedRevisionId).toBeNull();
    const rev = await db.pageRevision.findFirstOrThrow({ where: { pageId: page.id } });
    expect(rev.state).toBe("IN_REVIEW");
    const text = JSON.stringify(rev.contentJson);
    for (const s of ["Symptoms", "Modern authentication is off", "Sign in at office.com", a.key])
      expect(text).toContain(s);
    // IT staff only.
    expect(await can(alex, "view", { type: "BOOK", id: page.bookId })).toBe(true);
    expect(await can(kim, "view", { type: "BOOK", id: page.bookId })).toBe(false);
    // The problem and its incident cite it.
    expect((await db.ticketPageLink.findMany({ where: { pageId: page.id } })).map((l) => l.ticketId).sort()).toEqual(
      [a.id, p.id].sort(),
    );
    expect(await db.auditEvent.count({ where: { action: "problem.known_error", entityId: p.id } })).toBe(1);

    // Back to investigating and Known error again: the same page; a new incident gets it cited too.
    await changeStatus(alex, { id: p.id, status: "INVESTIGATING" });
    await changeStatus(alex, { id: p.id, status: "KNOWN_ERROR" });
    expect(await db.page.count({ where: { bookId: page.bookId } })).toBe(1);
    const b = await incident(pat, "Password prompt in Outlook again");
    await linkIncident(alex, { problemId: p.id, incident: b.key });
    expect(await db.ticketPageLink.count({ where: { pageId: page.id, ticketId: b.id } })).toBe(1);
  });

  it("an Admin's page is published directly, in the same book", async () => {
    const first = await createProblem(alex, { incidentIds: [], title: "VPN drops at 5 pm" });
    await updateProblemDetails(alex, { id: first.id, rootCause: "Lease renewals", workaround: "" });
    await markKnownError(alex, { id: first.id });
    const p = await createProblem(ada, { incidentIds: [], title: "Scanners drop off the network" });
    await updateProblemDetails(ada, { id: p.id, rootCause: "", workaround: "Restart the scanner." });
    const r = await markKnownError(ada, { id: p.id });
    expect(r).toMatchObject({ created: true, live: true });
    const books = await db.book.findMany({ where: { name: "Known errors" } });
    expect(books).toHaveLength(1);
  });
});

describe("resolving a problem", () => {
  it("needs what fixed it; can resolve its open incidents with the same notes", async () => {
    const a = await incident(kim, "Outlook keeps asking for my password");
    const b = await incident(pat, "Password prompt in Outlook again");
    const c = await incident(pat, "Outlook prompt, third time");
    await changeStatus(alex, {
      id: c.id,
      status: "RESOLVED",
      resolutionCode: "Workaround",
      resolutionNotes: "Re-signed in",
    });
    const p = await createProblem(alex, { incidentIds: [a.id, b.id, c.id] });
    await changeStatus(alex, { id: p.id, status: "INVESTIGATING" });
    await expect(changeStatus(alex, { id: p.id, status: "RESOLVED" })).rejects.toBeInstanceOf(BadRequestError);

    await changeStatus(alex, {
      id: p.id,
      status: "RESOLVED",
      resolutionNotes: "Modern authentication is on for every mailbox now.",
      resolveIncidents: true,
    });
    const rows = await db.ticket.findMany({ where: { id: { in: [a.id, b.id, c.id] } }, orderBy: { number: "asc" } });
    expect(rows.map((t) => [t.status, t.resolutionCode])).toEqual([
      ["RESOLVED", "Fixed"],
      ["RESOLVED", "Fixed"],
      ["RESOLVED", "Workaround"], // already resolved: left as it was
    ]);
    expect(rows[0]!.resolutionNotes).toBe("Modern authentication is on for every mailbox now.");
    expect(await db.notification.count({ where: { userId: kim.userId, event: "ticket.resolved" } })).toBe(1);
    // The agent who raised the problem isn't told about their own record.
    expect(await db.notification.count({ where: { ticketId: p.id, event: "ticket.resolved" } })).toBe(0);
  });

  it("without the box ticked, the incidents stay as they are", async () => {
    const a = await incident(kim, "Label printer jammed again");
    const p = await createProblem(alex, { incidentIds: [a.id] });
    await changeStatus(alex, { id: p.id, status: "RESOLVED", resolutionNotes: "New rollers fitted." });
    expect((await db.ticket.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("NEW");
  });
});

describe("notes only", () => {
  it("a problem takes internal notes, not replies", async () => {
    const p = await createProblem(alex, { incidentIds: [], title: "VPN drops at 5 pm" });
    await expect(
      addComment(alex, { ticketId: p.id, bodyHtml: "<p>Hello</p>", visibility: "PUBLIC" }),
    ).rejects.toBeInstanceOf(BadRequestError);
    const r = await addComment(alex, {
      ticketId: p.id,
      bodyHtml: "<p>Checked the firewall logs.</p>",
      visibility: "INTERNAL",
    });
    expect(r.commentId).toBeTruthy();
  });
});
