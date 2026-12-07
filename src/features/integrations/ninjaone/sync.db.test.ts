import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { testActor } from "../../../../tests/actors";
import { bootstrap } from "../../../../scripts/bootstrap";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, SYSTEM_USERS, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { BadRequestError, ConflictError } from "@/server/errors";
import { clearSettingsCache, setSetting } from "@/server/settings";
import {
  NinjaOneError,
  type N1LogEntry,
  type N1Person,
  type N1Status,
  type N1Ticket,
  type NinjaOneApi,
} from "./client";
import {
  getNinjaOneSetup,
  ninjaOneHealth,
  ninjaOneSourceOf,
  pullNinjaOne,
  runNinjaOneImportJob,
  saveNinjaOneConnection,
  saveNinjaOneScope,
  setNinjaOnePull,
  startNinjaOneImport,
} from "./service";
import { NINJAONE, syncNinjaOne } from "./sync";

const enqueued: Array<{ queue: string; job: string; data: unknown }> = [];
vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async (queue: string, job: string, data: unknown) => {
    enqueued.push({ queue, job, data });
    return "job-id";
  },
}));

/** 1 October 2025, 09:00 UTC, in NinjaOne's epoch seconds. */
const T0 = Date.UTC(2025, 9, 1, 9) / 1000;
const HOUR = 3600;
const DAY = 24 * HOUR;
const at = (s: number) => new Date(s * 1000);

const STATUSES: N1Status[] = [
  { statusId: 1000, name: "NEW" },
  { statusId: 2000, name: "OPEN" },
  { statusId: 3000, name: "WAITING" },
  { statusId: 4000, name: "PAUSED" },
  { statusId: 5000, name: "RESOLVED" },
  { statusId: 6000, name: "CLOSED" },
];
const status = (statusId: number) => ({ statusId, name: STATUSES.find((s) => s.statusId === statusId)!.name });

const PEOPLE: N1Person[] = [
  { uid: "u-alex", id: 11, firstName: "Alex", lastName: "Agent", email: "alex@example.com", userType: "TECHNICIAN" },
  { uid: "u-taylor", id: 12, firstName: "Taylor", lastName: "Tech", email: "taylor@msp.test", userType: "TECHNICIAN" },
  { uid: "u-kim", firstName: "Kim", lastName: "Employee", email: "kim@example.com", userType: "END_USER" },
  { uid: "u-nova", firstName: "Nova", lastName: "Newhire", email: "Nova@Example.com", userType: "END_USER" },
  { uid: "u-vic", firstName: "Vic", lastName: "Vendor", userType: "CONTACT" },
];

/** NinjaOne in memory, behind the same interface as the real client. */
function fakeNinjaOne() {
  const tickets = new Map<number, N1Ticket>();
  const logs = new Map<number, N1LogEntry[]>();
  const fetched: number[] = [];
  const failing = new Map<number, Error>();
  let requests = 0;
  let nextEntry = 9000;
  const api: NinjaOneApi = {
    get requests() {
      return requests;
    },
    boards: async () => {
      requests++;
      return [
        { id: 2, name: "Open tickets", system: true, ticketCount: 1 },
        { id: 1, name: "All tickets", system: true, ticketCount: tickets.size },
      ];
    },
    statuses: async () => {
      requests++;
      return STATUSES;
    },
    people: async () => {
      requests++;
      return PEOPLE;
    },
    async *boardRows() {
      requests++;
      yield [...tickets.values()]
        .filter((t) => !t.deleted)
        .map((t) => ({
          id: t.id,
          summary: t.subject,
          status: t.status?.name,
          createTime: t.createTime,
          lastUpdated: t.version,
        }));
    },
    ticket: async (id) => {
      requests++;
      fetched.push(id);
      const err = failing.get(id);
      if (err) throw err;
      const t = tickets.get(id);
      return t ? structuredClone(t) : null;
    },
    logEntries: async (id) => {
      requests++;
      return structuredClone(logs.get(id) ?? []);
    },
  };
  return {
    api,
    fetched,
    failing,
    add(t: N1Ticket, entries: Array<Omit<N1LogEntry, "id"> & { id?: number }> = []) {
      tickets.set(t.id, { ...t, version: t.version ?? 1 });
      logs.set(
        t.id,
        entries.map((e) => ({ id: nextEntry++, ...e })),
      );
    },
    /** A change made in NinjaOne: the version moves (and so does the board row). */
    change(id: number, patch: Partial<N1Ticket>) {
      const t = tickets.get(id)!;
      tickets.set(id, { ...t, ...patch, version: (t.version ?? 1) + 1 });
    },
    comment(id: number, e: Omit<N1LogEntry, "id">) {
      logs.get(id)!.push({ id: nextEntry++, ...e });
      const t = tickets.get(id)!;
      tickets.set(id, { ...t, version: (t.version ?? 1) + 1 });
    },
    remove(id: number) {
      tickets.delete(id);
    },
  };
}

/** Three tickets: closed with comments, an open request, a new one with no requester. */
function demo(n1 = fakeNinjaOne()) {
  n1.add(
    {
      id: 101,
      subject: "Printer jams on the second floor",
      type: "PROBLEM",
      status: status(6000),
      severity: "MAJOR",
      priority: "HIGH",
      requesterUid: "u-kim",
      assignedAppUserId: 11,
      tags: ["printer", " printer ", "hardware"],
      createTime: T0,
    },
    [
      { type: "DESCRIPTION", body: "It jams <every> time.", appUserContactUid: "u-kim", createTime: T0 },
      { type: "SAVE", system: true, body: "Status changed", createTime: T0 + 60 },
      {
        type: "COMMENT",
        body: "Looking at it now.",
        publicEntry: true,
        appUserContactUid: "u-alex",
        appUserContactType: "TECHNICIAN",
        createTime: T0 + HOUR,
      },
      {
        type: "COMMENT",
        htmlBody: "<p>Replaced the roller.<script>alert(1)</script></p>",
        publicEntry: false,
        appUserContactUid: "u-alex",
        appUserContactType: "TECHNICIAN",
        createTime: T0 + 2 * HOUR,
      },
    ],
  );
  n1.add(
    {
      id: 102,
      subject: "New starter needs a laptop",
      type: "QUESTION",
      status: status(2000),
      requesterUid: "u-nova",
      assignedAppUserId: 12,
      ccList: { emails: ["kim@example.com", "nobody@example.com"] },
      createTime: T0 + 2 * DAY,
    },
    [{ type: "DESCRIPTION", htmlBody: "<p>Starts Monday.</p>", appUserContactUid: "u-nova", createTime: T0 + 2 * DAY }],
  );
  n1.add(
    {
      id: 103,
      subject: "",
      type: "INCIDENT",
      status: status(1000),
      severity: "CRITICAL",
      createTime: T0 + 3 * DAY,
    },
    [
      {
        type: "COMMENT",
        body: "Our circuit is down at the depot.",
        publicEntry: true,
        appUserContactUid: "u-vic",
        appUserContactType: "CONTACT",
        createTime: T0 + 3 * DAY + 60,
      },
    ],
  );
  return n1;
}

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

const ticketOf = async (ninjaOneId: number) => {
  const ref = await db.externalRef.findFirstOrThrow({
    where: { system: NINJAONE, externalType: "ticket", externalId: String(ninjaOneId) },
  });
  return db.ticket.findUniqueOrThrow({
    where: { id: ref.entityId },
    include: {
      comments: { orderBy: { createdAt: "asc" } },
      participants: true,
      taggings: { include: { tag: true } },
    },
  });
};

const admin = testActor(["ADMIN"]);
let alex: Actor; // an agent; NinjaOne technician 11
let kim: Actor; // an employee; NinjaOne end user

beforeAll(() => {
  // The client secret is stored encrypted with the app key.
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  resetConfigForTests();
});

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  enqueued.length = 0;
  alex = await person("alex", ["AGENT"]);
  kim = await person("kim");
});

describe("bringing NinjaOne's tickets over", () => {
  it("imports tickets with their comments, people, status and priority, and no side effects", async () => {
    await setSetting(admin, "ai.enabled", true);
    const n1 = demo();
    const report = await syncNinjaOne(n1.api, { mode: "import", boardId: 1 });
    expect(report.counts).toMatchObject({ seen: 3, created: 3, updated: 0, failed: 0, people: 1, comments: 3 });

    const closed = await ticketOf(101);
    const desk = await db.group.findFirstOrThrow({ where: { name: "Service Desk" } });
    expect(closed).toMatchObject({
      type: "INCIDENT",
      status: "CLOSED",
      channel: "IMPORT",
      impact: "HIGH",
      urgency: "HIGH",
      priority: "P1",
      requesterId: kim.userId,
      assigneeId: alex.userId,
      resolvedById: alex.userId,
      assignmentGroupId: desk.id,
      title: "Printer jams on the second floor",
      createdAt: at(T0),
      firstRespondedAt: at(T0 + HOUR),
      resolvedAt: at(T0 + 2 * HOUR),
      closedAt: at(T0 + 2 * HOUR),
      resolutionNotes: "Replaced the roller.",
    });
    expect(closed.descriptionHtml).toBe("<p>It jams &lt;every&gt; time.</p>");
    expect(closed.comments.map((c) => [c.visibility, c.authorId, c.bodyHtml])).toEqual([
      ["PUBLIC", alex.userId, "<p>Looking at it now.</p>"],
      ["INTERNAL", alex.userId, "<p>Replaced the roller.</p>"],
    ]);
    expect(closed.comments.every((c) => c.channel === "IMPORT")).toBe(true);
    expect(closed.taggings.map((t) => t.tag.name).sort()).toEqual(["hardware", "printer"]);

    // A requester IT Hub didn't know is added (active, no roles), as the directory sync would.
    const request = await ticketOf(102);
    const nova = await db.user.findUniqueOrThrow({ where: { id: request.requesterId } });
    expect(nova).toMatchObject({ email: "nova@example.com", name: "Nova Newhire", kind: "ENTRA", isActive: true });
    expect(nova.roles).toEqual([]);
    // A technician who isn't an agent in IT Hub: unassigned, said once.
    expect(request).toMatchObject({ type: "SERVICE_REQUEST", status: "FULFILLING", assigneeId: null });
    expect(report.warnings).toEqual([
      expect.objectContaining({ type: "person", message: expect.stringContaining("Taylor Tech (taylor@msp.test)") }),
    ]);
    expect(request.participants.map((p) => [p.userId, p.role])).toEqual([[kim.userId, "CC"]]);

    // No requester: the NinjaOne system user. A comment author IT Hub can't name gets a byline.
    const fresh = await ticketOf(103);
    expect(fresh).toMatchObject({
      title: "NinjaOne ticket 103",
      status: "NEW",
      requesterId: SYSTEM_USERS.ninjaone.id,
      impact: "HIGH",
      urgency: "MEDIUM",
      priority: "P2",
    });
    expect(fresh.comments[0]).toMatchObject({ authorId: null, authorEmail: null });
    expect(fresh.comments[0]!.bodyHtml).toContain("<strong>Vic Vendor</strong> (in NinjaOne)");

    expect(await db.externalRef.count({ where: { system: NINJAONE, externalType: "log-entry" } })).toBe(3);
    expect(await db.notification.count()).toBe(0);
    expect(await db.ticketSla.count()).toBe(0);
    expect(await db.emailMessage.count()).toBe(0);
    const audits = await db.auditEvent.findMany({ where: { action: "ticket.import" } });
    expect(audits).toHaveLength(3);
    expect(audits.every((a) => a.actorId === SYSTEM_USERS.ninjaone.id)).toBe(true);
    // Only the closed one goes to AI (indexing resolved tickets); no triage for the others.
    expect(enqueued).toEqual([{ queue: "ai", job: "ticketResolved", data: { ticketId: closed.id } }]);
  });

  it("can run again without duplicating anything", async () => {
    const n1 = demo();
    await syncNinjaOne(n1.api, { mode: "import", boardId: 1 });
    const again = await syncNinjaOne(n1.api, { mode: "import", boardId: 1 });
    expect(again.counts).toMatchObject({ seen: 3, created: 0, updated: 0, unchanged: 3, people: 0, comments: 0 });
    expect(await db.ticket.count()).toBe(3);
    expect(await db.ticketComment.count()).toBe(3);
    expect(await db.user.count({ where: { email: "nova@example.com" } })).toBe(1);
    expect(await db.auditEvent.count({ where: { action: { startsWith: "ticket.import" } } })).toBe(3);
  });

  it("pulls what changed in NinjaOne and keeps what changed only in IT Hub", async () => {
    const n1 = demo();
    await syncNinjaOne(n1.api, { mode: "import", boardId: 1 });
    const request = await ticketOf(102);
    await db.ticket.update({ where: { id: request.id }, data: { title: "Laptop for Nova (edited in IT Hub)" } });

    n1.change(102, { status: status(3000), priority: "HIGH" });
    n1.comment(102, {
      type: "COMMENT",
      body: "Which model?",
      publicEntry: true,
      appUserContactUid: "u-alex",
      appUserContactType: "TECHNICIAN",
      createTime: T0 + 2 * DAY + HOUR,
    });
    n1.change(101, { status: status(2000) }); // reopened
    n1.add({
      id: 104,
      subject: "VPN drops",
      type: "INCIDENT",
      status: status(1000),
      requesterUid: "u-kim",
      createTime: T0 + 4 * DAY,
    });

    n1.fetched.length = 0;
    const pull = await syncNinjaOne(n1.api, { mode: "pull", boardId: 1 });
    expect(pull.counts).toMatchObject({ created: 1, updated: 2, unchanged: 1, comments: 1 });
    expect(n1.fetched.sort()).toEqual([101, 102, 103, 104]);

    const after = await ticketOf(102);
    expect(after).toMatchObject({
      title: "Laptop for Nova (edited in IT Hub)",
      status: "PENDING",
      pendingReason: "USER",
      urgency: "HIGH",
    });
    expect(after.comments.map((c) => c.bodyText)).toEqual(["Which model?"]);

    const reopened = await ticketOf(101);
    expect(reopened).toMatchObject({ status: "IN_PROGRESS", reopenCount: 1, resolvedAt: null, closedAt: null });
    expect(await db.auditEvent.count({ where: { action: "ticket.import.update" } })).toBe(2);

    // Nothing moved since: the closed-and-quiet ones aren't even fetched, and nothing is added twice.
    n1.change(101, { status: status(6000) });
    await syncNinjaOne(n1.api, { mode: "pull", boardId: 1 });
    n1.fetched.length = 0;
    const quiet = await syncNinjaOne(n1.api, { mode: "pull", boardId: 1 });
    expect(quiet.counts).toMatchObject({ created: 0, updated: 0, comments: 0 });
    expect(n1.fetched).not.toContain(101);
    expect((await ticketOf(102)).comments).toHaveLength(1);
    expect((await ticketOf(101)).status).toBe("CLOSED");
  });

  it("brings over only tickets created on or after the date chosen", async () => {
    const n1 = demo();
    const report = await syncNinjaOne(n1.api, { mode: "import", boardId: 1, since: "2025-10-02" });
    expect(report.counts).toMatchObject({ seen: 3, created: 2, skipped: 1 });
    expect(n1.fetched).not.toContain(101);
    await expect(ticketOf(101)).rejects.toThrow();
  });

  it("notes tickets deleted in NinjaOne, and leaves alone ones deleted in IT Hub", async () => {
    const n1 = demo();
    await syncNinjaOne(n1.api, { mode: "import", boardId: 1 });
    n1.remove(102);
    const fresh = await ticketOf(103);
    await db.ticket.update({ where: { id: fresh.id }, data: { deletedAt: new Date() } });
    n1.change(103, { subject: "Depot circuit down" });

    const pull = await syncNinjaOne(n1.api, { mode: "pull", boardId: 1 });
    expect(pull.counts).toMatchObject({ gone: 1, skipped: 1, updated: 0 });
    expect(pull.warnings).toEqual([expect.objectContaining({ type: "ticket", sourceId: "103" })]);
    expect((await ticketOf(102)).deletedAt).toBeNull(); // kept in IT Hub
    const ref = await db.externalRef.findFirstOrThrow({ where: { system: NINJAONE, externalId: "102" } });
    expect(ref.metadata).toMatchObject({ gone: true, open: false });
    expect((await ticketOf(103)).title).toBe("NinjaOne ticket 103");

    n1.fetched.length = 0;
    await syncNinjaOne(n1.api, { mode: "pull", boardId: 1 });
    expect(n1.fetched).not.toContain(102);
  });

  it("carries on past a ticket that fails, and stops when NinjaOne refuses IT Hub", async () => {
    const n1 = demo();
    n1.failing.set(102, new NinjaOneError("NinjaOne answered 500", "api", 500));
    const report = await syncNinjaOne(n1.api, { mode: "import", boardId: 1 });
    expect(report.counts).toMatchObject({ created: 2, failed: 1 });
    expect(report.warnings).toContainEqual(expect.objectContaining({ sourceId: "102" }));

    n1.failing.set(102, new NinjaOneError("The client secret was refused", "auth", 401));
    await expect(syncNinjaOne(n1.api, { mode: "import", boardId: 1 })).rejects.toThrow("refused");
  });
});

describe("Admin → NinjaOne", () => {
  const connect = (api: NinjaOneApi) =>
    saveNinjaOneConnection(
      admin,
      { url: "acme.ninjarmm.com/#/dashboard", clientId: "client-id-123", clientSecret: "s3cret" },
      { api },
    );

  it("connects, imports as a job, then keeps pulling at its interval", async () => {
    const n1 = demo();
    const { check, view } = await connect(n1.api);
    expect(check.ok).toBe(true);
    expect(view).toMatchObject({ url: "https://acme.ninjarmm.com", connected: true, ready: true, boardId: 1 });
    expect(view.hasSecret).toBe(true);
    // The secret is stored encrypted and never audited.
    const audits = await db.auditEvent.findMany({ where: { entityType: "setting" } });
    expect(JSON.stringify(audits)).not.toContain("s3cret");

    await expect(setNinjaOnePull(admin, { enabled: true, minutes: 5 })).rejects.toThrow(BadRequestError);

    const job = await startNinjaOneImport(admin, { inline: true });
    await expect(startNinjaOneImport(admin, { inline: true })).rejects.toThrow(ConflictError);
    const report = await runNinjaOneImportJob(job.id, { api: n1.api });
    expect(report).toMatchObject({ counts: { created: 3 } });
    const done = await db.importJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.status).toBe("SUCCEEDED");
    expect(done.stats).toMatchObject({ counts: { created: 3 } });
    expect(done.warnings).toMatchObject({ warnings: [expect.objectContaining({ type: "person" })] });
    expect(
      await db.auditEvent.count({ where: { action: { in: ["import.ninjaone.start", "import.ninjaone.finish"] } } }),
    ).toBe(2);

    expect(await pullNinjaOne({ api: n1.api })).toEqual({ skipped: "off" });
    await setNinjaOnePull(admin, { enabled: true, minutes: 5 });
    const now = new Date();
    n1.add({ id: 105, subject: "Monitor flickers", type: "INCIDENT", status: status(1000), createTime: T0 + 5 * DAY });
    const first = await pullNinjaOne({ api: n1.api, now });
    expect(first.report?.counts.created).toBe(1);
    expect(await pullNinjaOne({ api: n1.api, now: new Date(now.getTime() + 60_000) })).toEqual({ skipped: "not yet" });
    expect((await pullNinjaOne({ api: n1.api, now: new Date(now.getTime() + 5 * 60_000) })).report).toBeDefined();

    const setup = await getNinjaOneSetup(admin);
    expect(setup).toMatchObject({ imported: 4, importRunning: false, pull: { enabled: true, minutes: 5 } });
    expect(setup.pull.state?.lastSuccessAt).toBeDefined();
    expect((await ninjaOneHealth()).status).toBe("ok");

    // A failing pull shows on the health check.
    n1.failing.set(102, new NinjaOneError("The client secret was refused", "auth", 401));
    expect(await pullNinjaOne({ api: n1.api, force: true })).toEqual({ skipped: "failed" });
    expect(await ninjaOneHealth()).toMatchObject({ status: "degraded" });
  });

  it("marks a failed import job, and checks the board picked", async () => {
    const n1 = demo();
    await connect(n1.api);
    await expect(saveNinjaOneScope(admin, { boardId: 99, since: "" })).rejects.toThrow(BadRequestError);
    await saveNinjaOneScope(admin, { boardId: 2, since: "2025-10-02" });
    const job = await startNinjaOneImport(admin, { inline: true });
    expect(job.options).toMatchObject({ boardId: 2, since: "2025-10-02" });
    n1.failing.set(103, new NinjaOneError("Not allowed", "scope", 403));
    await expect(runNinjaOneImportJob(job.id, { api: n1.api })).rejects.toThrow("Not allowed");
    const failed = await db.importJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(failed).toMatchObject({ status: "FAILED", error: "Not allowed" });
  });

  it("sends the saved secret only to the address it was entered for", async () => {
    const n1 = demo();
    await connect(n1.api);
    const elsewhere = { url: "https://attacker.example", clientId: "client-id-123", clientSecret: "" };
    await expect(saveNinjaOneConnection(admin, elsewhere, { api: n1.api })).rejects.toThrow(
      "enter the client secret again",
    );
    expect((await getNinjaOneSetup(admin)).url).toBe("https://acme.ninjarmm.com");
    // Same address: the saved secret is kept.
    const same = { url: "https://acme.ninjarmm.com", clientId: "client-id-456", clientSecret: "" };
    await expect(saveNinjaOneConnection(admin, same, { api: n1.api })).resolves.toMatchObject({ check: { ok: true } });
  });

  it("links a ticket to NinjaOne for IT staff only", async () => {
    const n1 = demo();
    await connect(n1.api);
    await syncNinjaOne(n1.api, { mode: "import", boardId: 1 });
    const t = await ticketOf(101);
    expect(await ninjaOneSourceOf(alex, t.id)).toEqual({
      number: "101",
      url: "https://acme.ninjarmm.com/#/ticketing/ticket/101",
    });
    expect(await ninjaOneSourceOf(kim, t.id)).toBeUndefined();
  });

  it("is only for admins", async () => {
    await expect(getNinjaOneSetup(alex)).rejects.toThrow();
    await expect(startNinjaOneImport(alex)).rejects.toThrow();
  });
});
