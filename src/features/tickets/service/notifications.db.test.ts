import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { alertBreakGlass } from "@/features/admin/breakglass-alerts";
import { sendReviewReminders } from "@/features/docs/service/reminders";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, systemActor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, setSetting } from "@/server/settings";
import { submitRequest } from "./catalog";
import { getPreferences, listNotifications, markRead, savePreferences, unreadNotifications } from "./notifications";
import { saveAssignmentGroup } from "./config";
import { sweepSlaClocks } from "./sla";
import { addComment, changeStatus, createTicket, updateTicket } from "./tickets";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

const MAILBOX = "helpdesk@mercerlandmark.com";

async function person(name: string, roles: Role[] = []): Promise<Actor> {
  const u = await db.user.create({ data: { email: `${name}@mercerlandmark.com`, name, roles } });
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

const outbox = () => db.emailMessage.findMany({ where: { direction: "OUTBOUND" }, orderBy: { createdAt: "asc" } });

let riley: Actor;
let alex: Actor;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  await setSetting(systemActor(), "email.mailbox", MAILBOX);
  await setSetting(systemActor(), "email.enabled", true);
  riley = await person("riley");
  alex = await person("alex", ["AGENT"]);
});

describe("notifications follow each person's settings", () => {
  it("a requester gets IT's reply in the app and by email; an internal note reaches nobody", async () => {
    const t = await createTicket(alex, { title: "Monitor flickers", requesterId: riley.userId });
    await db.emailMessage.deleteMany(); // the "IT logged this for you" email
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>Which model?</p>" });
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>Dock firmware?</p>", visibility: "INTERNAL" });

    expect((await listNotifications(riley)).map((n) => n.title)).toEqual([
      "Reply on " + t.key + ": Monitor flickers",
      `IT logged ${t.key} for you: Monitor flickers`,
    ]);
    const mail = await outbox();
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({
      toAddresses: ["riley@mercerlandmark.com"],
      subject: `[${t.key}] Monitor flickers`,
    });
    expect(mail[0]!.bodyHtml).toContain("alex replied:");
    expect(mail[0]!.bodyHtml).toContain("Which model?");
    expect(mail[0]!.bodyHtml).not.toContain("Dock firmware");
  });

  it("someone who turns off a channel doesn't get it there; settings store only what differs", async () => {
    await savePreferences(riley, {
      prefs: [
        { event: "ticket.replied", channel: "EMAIL", enabled: false },
        { event: "ticket.replied", channel: "IN_APP", enabled: true }, // the default: not stored
      ],
    });
    expect(await db.notificationPreference.findMany({ where: { userId: riley.userId } })).toMatchObject([
      { event: "ticket.replied", channel: "EMAIL", enabled: false },
    ]);
    expect((await getPreferences(riley)).prefs.find((p) => p.event === "ticket.replied")).toMatchObject({
      IN_APP: true,
      EMAIL: false,
    });
    // Requesters don't see the agents' events.
    expect((await getPreferences(riley)).prefs.some((p) => p.audience === "agent")).toBe(false);
    expect((await getPreferences(alex)).prefs.some((p) => p.event === "ticket.assigned")).toBe(true);

    const t = await createTicket(alex, { title: "VPN", requesterId: riley.userId });
    await db.emailMessage.deleteMany();
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>Try again?</p>" });
    expect(await outbox()).toEqual([]);
    expect(await unreadNotifications(riley)).toBe(2);
    expect(await db.auditEvent.count({ where: { action: "notification.preferences" } })).toBe(1);
  });

  it("nothing is emailed while email is off; the app still shows it", async () => {
    await setSetting(systemActor(), "email.enabled", false);
    const t = await createTicket(alex, { title: "Printer", requesterId: riley.userId });
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>On it.</p>" });
    expect(await outbox()).toEqual([]);
    expect(await unreadNotifications(riley)).toBe(2);
  });

  it("marks read one at a time or all at once, only your own", async () => {
    const t = await createTicket(alex, { title: "Printer", requesterId: riley.userId });
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>On it.</p>" });
    const [first] = await listNotifications(riley);
    await markRead(alex, { ids: [first!.id] }); // not alex's
    expect(await unreadNotifications(riley)).toBe(2);
    await markRead(riley, { ids: [first!.id] });
    expect(await unreadNotifications(riley)).toBe(1);
    await markRead(riley, { all: true });
    expect(await unreadNotifications(riley)).toBe(0);
  });

  it("a requester's own ticket is confirmed by email (not in the app)", async () => {
    const t = await createTicket(riley, { title: "Keyboard sticks", descriptionHtml: "<p>The E key.</p>" });
    expect(await unreadNotifications(riley)).toBe(0);
    const [mail] = await outbox();
    expect(mail).toMatchObject({ toAddresses: ["riley@mercerlandmark.com"], subject: `[${t.key}] Keyboard sticks` });
    expect(mail!.bodyHtml).toContain("We've received your ticket");
  });

  it("the resolved email asks for a rating with links that only open the ticket", async () => {
    const t = await createTicket(alex, { title: "Mouse", requesterId: riley.userId });
    await db.emailMessage.deleteMany();
    await changeStatus(alex, {
      id: t.id,
      status: "RESOLVED",
      resolutionCode: "Hardware replaced",
      resolutionNotes: "New mouse on your desk.",
    });
    const [mail] = await outbox();
    expect(mail!.bodyHtml).toContain("New mouse on your desk.");
    for (const n of [1, 5]) expect(mail!.bodyHtml).toContain(`http://localhost:3000/tickets/${t.key}?rate=${n}#rate`);
  });

  it("an approval request is its own email, with a button to the approval page", async () => {
    const boss = await person("boss");
    const r = await submitRequest(riley, {
      item: "new-employee",
      formData: {
        employeeName: "Jo",
        jobTitle: "Clerk",
        manager: boss.userId,
        site: (await db.site.create({ data: { name: "Celina" } })).id,
        startDate: "2027-01-04",
      },
    });
    const approval = await db.approval.findFirstOrThrow({ where: { ticketId: r.id } });
    const mail = (await outbox()).find((m) => m.toAddresses.includes("boss@mercerlandmark.com"))!;
    expect(mail.subject).toBe(`Approval needed: ${r.key} New employee setup: Jo`);
    expect(mail.inReplyTo).toBeNull();
    expect(mail.bodyHtml).toContain(`http://localhost:3000/approvals/${approval.id}?via=email`);
    expect(mail.bodyHtml).toContain("Clerk");
  });
});

/** As the sign-in handler does: the alert is queued in the transaction that audits the attempt. */
const signInEvent = (action: string, detail: Record<string, unknown>, at?: Date) =>
  mutate(systemActor(), async (tx) => {
    await audit(tx, { action: `auth.breakglass.${action}`, entityType: "user", after: detail });
    await alertBreakGlass(tx, action, detail, at);
  });

describe("SLA breaches by email (acceptance criterion 2)", () => {
  it("emails the assignee, the team lead and the team mailbox", async () => {
    const lead = await person("lead", ["AGENT"]);
    const desk = await db.group.findFirstOrThrow({ where: { name: "Service Desk" } });
    await saveAssignmentGroup(systemActor(), {
      id: desk.id,
      name: desk.name,
      teamLeadId: lead.userId,
      email: "servicedesk@mercerlandmark.com",
      memberIds: [alex.userId, lead.userId],
    });
    const start = new Date("2026-12-07T14:00:00Z"); // Monday 9:00 Eastern
    const t = await createTicket(riley, { title: "Email down", urgency: "HIGH" }, { now: start });
    await updateTicket(alex, { id: t.id, impact: "HIGH", assigneeId: alex.userId, assignmentGroupId: desk.id }, start);
    await db.emailMessage.deleteMany();
    await sweepSlaClocks(new Date(start.getTime() + 16 * 60_000)); // P1: respond within 15 minutes
    const mail = (await outbox()).filter((m) => m.bodyHtml?.includes("breached"));
    expect(mail).toHaveLength(1);
    expect(mail[0]!.toAddresses.sort()).toEqual(
      ["alex@mercerlandmark.com", "lead@mercerlandmark.com", "servicedesk@mercerlandmark.com"].sort(),
    );
  });
});

describe("the break-glass alert email", () => {
  it("every sign-in is emailed; failed attempts at most once per 15 minutes; nothing without recipients", async () => {
    await signInEvent("login", { username: "breakglass", ip: "10.0.0.5" });
    expect(await outbox()).toEqual([]);

    await setSetting(systemActor(), "alerts.breakglassEmails", ["security@mercerlandmark.com"]);
    const at = new Date("2026-12-01T12:00:00Z");
    await signInEvent("login", { username: "breakglass", ip: "10.0.0.5" }, at);
    for (const minutes of [0, 5, 14, 16]) {
      const when = new Date(at.getTime() + minutes * 60_000);
      await signInEvent("totp_failed", { username: "breakglass", ip: "10.0.0.9" }, when);
    }
    const mail = await outbox();
    expect(mail.map((m) => m.subject)).toEqual([
      "Mercer Landmark IT Hub: break-glass sign-in (breakglass)",
      "Mercer Landmark IT Hub: failed break-glass sign-in (breakglass)",
      "Mercer Landmark IT Hub: failed break-glass sign-in (breakglass)",
    ]);
    expect(mail[0]).toMatchObject({ toAddresses: ["security@mercerlandmark.com"] });
    expect(mail[0]!.bodyHtml).toContain("10.0.0.5");
  });
});

describe("page-owner review reminders", () => {
  it("owners hear about overdue and soon-due pages, at most once a week", async () => {
    const kim = await person("kim", ["KNOWLEDGE_MANAGER"]);
    const book = await db.book.create({ data: { name: "Network", slug: "network" } });
    const page = (title: string, slug: string, due: string | null, ownerId: string | null = kim.userId) =>
      db.page.create({ data: { bookId: book.id, title, slug, ownerId, reviewDueAt: due ? new Date(due) : null } });
    await page("FortiGate VPN", "fortigate-vpn", "2026-11-01");
    await page("Wi-Fi at Celina", "wifi-celina", "2026-12-20");
    await page("Switch configs", "switch-configs", "2027-06-01"); // not due
    await page("Orphan", "orphan", "2026-01-01", null);

    const now = new Date("2026-12-01T12:00:00Z");
    expect(await sendReviewReminders(now)).toEqual({ owners: 1, pages: 2 });
    const [n] = await listNotifications(kim);
    expect(n).toMatchObject({
      title: "2 pages you own are due for review (1 overdue)",
      link: "/books/network/page/fortigate-vpn",
    });
    const [mail] = await outbox();
    expect(mail).toMatchObject({ toAddresses: ["kim@mercerlandmark.com"] });
    expect(mail!.bodyHtml).toContain("http://localhost:3000/books/network/page/wifi-celina");
    expect(mail!.bodyHtml).not.toContain("Switch configs");

    expect(await sendReviewReminders(new Date(now.getTime() + 3 * 24 * 3600_000))).toEqual({ owners: 0, pages: 0 });
    expect(await sendReviewReminders(new Date(now.getTime() + 8 * 24 * 3600_000))).toMatchObject({ owners: 1 });
  });
});
