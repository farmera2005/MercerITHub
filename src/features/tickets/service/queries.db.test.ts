import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { zonedInstant } from "../sla/business-time";
import { getTicketDetail, listTickets, myTickets, queueCounts, searchPeople } from "./queries";
import { addComment, changeStatus, createTicket, updateTicket } from "./tickets";

const at = (time: string) => {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return zonedInstant("2026-12-07", h * 60 + m, "America/New_York");
};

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

let kim: Actor;
let pat: Actor;
let alex: Actor;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  kim = await person("kim");
  pat = await person("pat");
  alex = await person("alex", ["AGENT"]);
});

describe("queues", () => {
  it("employees list only their own tickets; agents see the queues", async () => {
    const a = await createTicket(kim, { title: "Printer jammed on floor 2" }, { now: at("09:00") });
    await createTicket(pat, { title: "VPN keeps dropping" }, { now: at("09:05") });
    expect((await listTickets(kim, { queue: "all", status: "any" })).rows.map((r) => r.title)).toEqual([
      "Printer jammed on floor 2",
    ]);
    expect((await myTickets(pat)).map((r) => r.title)).toEqual(["VPN keeps dropping"]);
    expect((await listTickets(alex, { queue: "unassigned" })).total).toBe(2);
    await updateTicket(alex, { id: a.id, assigneeId: alex.userId }, at("09:10"));
    expect((await listTickets(alex, { queue: "mine" })).rows.map((r) => r.key)).toEqual([a.key]);
    const counts = await queueCounts(alex);
    expect(counts).toMatchObject({ mine: 1, unassigned: 1 });
    expect(counts.groups.find((g) => g.name === "Service Desk")?.open).toBe(2);
  });

  it("finds tickets by words or by key, and lists what's breaching soon", async () => {
    const a = await createTicket(kim, {
      title: "Scale house PC won't boot",
      descriptionHtml: "<p>Blue screen at the <b>scale</b></p>",
    });
    await createTicket(pat, { title: "New mouse" });
    expect((await listTickets(alex, { queue: "all", q: "blue screen" })).rows.map((r) => r.key)).toEqual([a.key]);
    expect((await listTickets(alex, { queue: "all", q: a.key.toLowerCase() })).rows.map((r) => r.key)).toEqual([a.key]);
    expect((await listTickets(alex, { queue: "all", q: "keyboard" })).total).toBe(0);

    // P1 (15 min to respond) now; the other ticket's P4 clock is days away.
    await updateTicket(alex, { id: a.id, impact: "HIGH", urgency: "HIGH" });
    const breaching = await listTickets(alex, { queue: "breaching" });
    expect(breaching.rows.map((r) => r.key)).toEqual([a.key]);
  });
});

describe("the ticket page", () => {
  it("hides internal notes and SLA details from the employee, and shows them the status timeline", async () => {
    const t = await createTicket(kim, { title: "Laptop slow" }, { now: at("09:00") });
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>On it</p>" }, { now: at("09:05") });
    await addComment(
      alex,
      { ticketId: t.id, bodyHtml: "<p>RAM is failing</p>", visibility: "INTERNAL" },
      { now: at("09:06") },
    );
    await changeStatus(alex, { id: t.id, status: "PENDING", pendingReason: "USER" }, at("09:10"));

    const forKim = await getTicketDetail(kim, t.key);
    expect(forKim.comments.map((c) => c.bodyText)).toEqual(["On it"]);
    expect(forKim).toMatchObject({
      internal: false,
      canReply: true,
      canNote: false,
      canUpdate: false,
      slas: [],
      activity: [],
    });
    expect(forKim.timeline.map((e) => e.status)).toEqual(["NEW", "PENDING"]);

    const forAlex = await getTicketDetail(alex, t.id);
    expect(forAlex.comments.map((c) => c.bodyText)).toEqual(["On it", "RAM is failing"]);
    expect(forAlex.slas).toHaveLength(2);
    expect(forAlex.activity.map((a) => a.action)).toEqual(
      expect.arrayContaining(["ticket.create", "ticket.note", "ticket.status"]),
    );

    await expect(getTicketDetail(pat, t.key)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getTicketDetail(alex, "INC-999999")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("the people picker finds people by name or email; employees get the plain directory", async () => {
    // Employees get a directory lookup (a request form's person fields): name, email and title only.
    const [found] = await searchPeople(kim, "pat");
    expect(Object.keys(found!).sort()).toEqual(["email", "id", "jobTitle", "name"]);
    expect((await searchPeople(alex, "PAT")).map((p) => p.email)).toEqual(["pat@example.com"]);
    expect((await searchPeople(alex, "example.com", { agentsOnly: true })).map((p) => p.name)).toEqual(["alex"]);
  });
});
