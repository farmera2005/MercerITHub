import { beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { decideApproval, submitRequest } from "@/features/tickets/service/catalog";
import { saveChangeSettings } from "@/features/tickets/service/change-config";
import { saveChange } from "@/features/tickets/service/changes";
import { saveAssignmentGroup } from "@/features/tickets/service/config";
import { getPreferences, savePreferences } from "@/features/tickets/service/notifications";
import { addComment, changeStatus, createTicket, updateTicket } from "@/features/tickets/service/tickets";
import { ticketKey } from "@/features/tickets/state-machines";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { clearSettingsCache, setSetting } from "@/server/settings";
import { sendApprovalCard } from "./approval-cards";
import { botCardAction, type BotPerson } from "./bot";
import type { AdaptiveCardJson, CardElement } from "./cards";
import { tabDeepLink } from "./links";
import { sendTeamsNotification } from "./notifications";
import { updateTicketCards } from "./ticket-cards";
import type { TeamsNotification } from "./ticket-hooks";

/** Teams notifications, approval cards and channel posts (PLAN.md §13.1 F, §13.3.7). */

// ── what leaves IT Hub: queued jobs and Teams
const enqueued: Array<{ queue: string; job: string; data: unknown }> = [];
vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async (queue: string, job: string, data: unknown) => {
    enqueued.push({ queue, job, data });
    return "job-id";
  },
}));

type Sent = { conversationId: string; card: AdaptiveCardJson; updateId?: string; id: string };
const delivered: Sent[] = [];
let nextId = 0;
vi.mock("./send", async (orig) => ({
  ...(await orig<typeof import("./send")>()),
  deliver: async (
    target: { conversationId: string },
    activity: { attachments?: Array<{ content: AdaptiveCardJson }> },
    opts: { updateId?: string } = {},
  ) => {
    const id = opts.updateId ?? `msg-${++nextId}`;
    delivered.push({ conversationId: target.conversationId, card: activity.attachments![0]!.content, ...opts, id });
    return id;
  },
}));

const BOT_APP_ID = "b0b0b0b0-0000-4000-8000-000000000001";

// ── people
type Person = Actor & BotPerson;
async function person(
  name: string,
  roles: Role[] = [],
  opts: { groupIds?: string[]; teams?: "used" | "installed" } = {},
) {
  const u = await db.user.create({
    data: {
      email: `${name.toLowerCase()}@example.com`,
      name,
      roles,
      teamsUsedAt: opts.teams === "used" ? new Date() : null,
    },
  });
  for (const groupId of opts.groupIds ?? []) await db.groupMember.create({ data: { groupId, userId: u.id } });
  if (opts.teams) await chat(u.id, name);
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: u.id,
    displayName: name,
    name,
    roles: all,
    groupIds: opts.groupIds ?? [],
    principalKeys: principalKeysFor(all, opts.groupIds ?? []),
  } satisfies Person;
}

const chatId = (name: string) => `a:chat-${name.toLowerCase()}`;
async function chat(userId: string, name: string) {
  const conversationId = chatId(name);
  await db.teamsConversationRef.create({
    data: {
      userId,
      conversationId,
      reference: { serviceUrl: "http://teams.test/teams/", conversationId, tenantId: "t", teamsUserId: `29:${userId}` },
    },
  });
}

async function channel(key: string, name: string) {
  await db.teamsConversationRef.create({
    data: {
      channelKey: key,
      conversationId: key,
      reference: {
        serviceUrl: "http://teams.test/teams/",
        conversationId: key,
        tenantId: "t",
        teamId: "19:team",
        teamName: "IT Department",
        channelName: name,
      },
    },
  });
}

/** Runs the Teams jobs queued so far, as the worker would. */
async function runTeamsJobs() {
  while (enqueued.length) {
    const j = enqueued.shift()!;
    if (j.queue !== "teams") continue;
    if (j.job === "notify") await sendTeamsNotification(j.data as TeamsNotification);
    if (j.job === "approvalCard") {
      const d = j.data as { approvalId: string; userId: string };
      await sendApprovalCard(d.approvalId, d.userId);
    }
    if (j.job === "ticketCard") await updateTicketCards((j.data as { ticketId: string }).ticketId);
  }
}

// ── reading cards
function all(card: unknown): CardElement[] {
  const out: CardElement[] = [];
  const visit = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(visit);
    if (!x || typeof x !== "object") return;
    out.push(x as CardElement);
    for (const k of ["body", "actions", "items", "columns", "card"]) visit((x as CardElement)[k]);
  };
  visit(card);
  return out;
}
const texts = (c: unknown) =>
  all(c)
    .filter((e) => e.type === "TextBlock" || e.type === "FactSet")
    .map((e) =>
      e.type === "FactSet"
        ? (e.facts as Array<{ title: string; value: string }>).map((f) => `${f.title}: ${f.value}`).join("\n")
        : String(e.text),
    )
    .join("\n")
    .replace(/\\([\\`*_[\]()#>~|!])/g, "$1"); // as Teams shows plain() text
const button = (c: unknown, verb: string) => all(c).find((e) => e.type === "Action.Execute" && e.verb === verb);
const links = (c: unknown) =>
  all(c)
    .filter((e) => e.type === "Action.OpenUrl")
    .map((e) => ({ title: String(e.title), url: String(e.url) }));
/** What Teams sends when a button is clicked: its data plus the card's inputs as filled in. */
function click(card: unknown, verb: string, inputs: Record<string, unknown> = {}) {
  const b = button(card, verb);
  if (!b) throw new Error(`no ${verb} button in ${texts(card)}`);
  return { verb, data: { ...inputs, ...(b.data as object) } };
}
/** The latest version of each message sent to a conversation. */
function messages(conversationId: string): Sent[] {
  const byId = new Map<string, Sent>();
  for (const d of delivered.filter((x) => x.conversationId === conversationId)) byId.set(d.id, d);
  return [...byId.values()];
}

const admin = testActor(["ADMIN"]);
let riley: Person; // employee, uses Teams
let pat: Person; // employee, never opened Teams
let sam: Person; // agent

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  enqueued.length = 0;
  delivered.length = 0;
  riley = await person("Riley", [], { teams: "used" });
  pat = await person("Pat");
  sam = await person("Sam", ["AGENT"], { teams: "used" });
  const sd = await db.group.findFirstOrThrow({ where: { name: "Service Desk" } });
  await saveAssignmentGroup(admin, { id: sd.id, name: "Service Desk", memberIds: [sam.userId] });
  await setSetting(admin, "teams.enabled", true);
  await setSetting(admin, "teams.botAppId", BOT_APP_ID);
  clearSettingsCache();
});

const notifyJobs = () => enqueued.filter((j) => j.job === "notify").map((j) => j.data as TeamsNotification);

describe("notifications in Teams", () => {
  it("on by default for people who've used the bot or the tab, if the bot can reach them", async () => {
    const t = await createTicket(riley, { title: "Printer jammed" });
    const p = await createTicket(pat, { title: "Mouse broken" });
    enqueued.length = 0;
    await addComment(sam, { ticketId: t.id, bodyHtml: "<p>On my way.</p>", visibility: "PUBLIC" });
    await addComment(sam, { ticketId: p.id, bodyHtml: "<p>On my way.</p>", visibility: "PUBLIC" });
    expect(notifyJobs()).toEqual([
      expect.objectContaining({ userId: riley.userId, event: "ticket.replied", ticketId: t.id }),
    ]);

    // Pat installs the app (an app setup policy, say) but hasn't used it: still off by default.
    await chat(pat.userId, "Pat");
    enqueued.length = 0;
    await addComment(sam, { ticketId: p.id, bodyHtml: "<p>Which mouse?</p>", visibility: "PUBLIC" });
    expect(notifyJobs()).toEqual([]);
  });

  it("people's own settings win; nothing while Teams is off; a ticket with a card in their chat isn't told twice", async () => {
    await savePreferences(riley, { prefs: [{ event: "ticket.replied", channel: "TEAMS", enabled: false }] });
    await chat(pat.userId, "Pat");
    await savePreferences(pat, { prefs: [{ event: "ticket.replied", channel: "TEAMS", enabled: true }] });
    const t = await createTicket(riley, { title: "Printer jammed" });
    const p = await createTicket(pat, { title: "Mouse broken" });
    enqueued.length = 0;
    await addComment(sam, { ticketId: t.id, bodyHtml: "<p>On my way.</p>", visibility: "PUBLIC" });
    await addComment(sam, { ticketId: p.id, bodyHtml: "<p>On my way.</p>", visibility: "PUBLIC" });
    expect(notifyJobs().map((n) => n.userId)).toEqual([pat.userId]);

    // Pat's ticket has its card in Pat's chat (opened from the bot): the card says it.
    const ref = await db.teamsConversationRef.findFirstOrThrow({ where: { userId: pat.userId } });
    await db.teamsCard.create({ data: { kind: "TICKET", conversationId: ref.id, ticketId: p.id, activityId: "m1" } });
    enqueued.length = 0;
    await addComment(sam, { ticketId: p.id, bodyHtml: "<p>Fixed?</p>", visibility: "PUBLIC" });
    expect(notifyJobs()).toEqual([]);

    await setSetting(admin, "teams.enabled", false);
    clearSettingsCache();
    await db.teamsCard.deleteMany();
    enqueued.length = 0;
    await addComment(sam, { ticketId: p.id, bodyHtml: "<p>Hello?</p>", visibility: "PUBLIC" });
    expect(notifyJobs()).toEqual([]);
  });

  it("the message: the ticket in the tab (a Teams deep link) and in the browser; IT's own events open the browser", async () => {
    const t = await createTicket(riley, { title: "Printer jammed" });
    const key = ticketKey(await db.ticket.findUniqueOrThrow({ where: { id: t.id } }));
    enqueued.length = 0;
    await addComment(sam, { ticketId: t.id, bodyHtml: "<p>On my way.</p>", visibility: "PUBLIC" });
    await updateTicket(sam, { id: t.id, assigneeId: sam.userId }); // Sam assigns it to themself: not told
    await runTeamsJobs();
    const [m] = messages(chatId("Riley"));
    expect(texts(m!.card)).toContain("Printer jammed");
    expect(links(m!.card)).toEqual([
      { title: "Open in Teams", url: tabDeepLink(BOT_APP_ID, key) },
      { title: "Open in browser", url: expect.stringMatching(new RegExp(`/tickets/${key}$`)) },
    ]);
    expect(decodeURIComponent(links(m!.card)[0]!.url)).toContain(`"subEntityId":"INC-`);

    // An agent's event: the tab is a requester's IT Hub, so only the browser.
    const other = await person("Alex", ["AGENT"], { teams: "used" });
    const sd = await db.group.findFirstOrThrow({ where: { name: "Service Desk" } });
    await saveAssignmentGroup(admin, { id: sd.id, name: "Service Desk", memberIds: [sam.userId, other.userId] });
    delivered.length = 0;
    await updateTicket(sam, { id: t.id, assigneeId: other.userId });
    await runTeamsJobs();
    const [a] = messages(chatId("Alex"));
    expect(texts(a!.card)).toMatch(/assigned to you/);
    expect(links(a!.card).map((l) => l.title)).toEqual(["Open in browser"]);
  });
});

describe("approval cards", () => {
  it("a catalog request: the manager gets the card and approves it in Teams; recorded as made in Teams", async () => {
    const avery = await person("Avery", ["APPROVER"], { teams: "installed" });
    await db.user.update({ where: { id: riley.userId }, data: { managerId: avery.userId } });
    const r = await submitRequest(riley, { item: "software", formData: { software: "Visio", reason: "Floor plans" } });
    expect(enqueued.filter((j) => j.job === "approvalCard")).toHaveLength(1); // a card, not a plain message
    expect(notifyJobs().filter((n) => n.userId === avery.userId)).toEqual([]);
    await runTeamsJobs();
    const [card] = messages(chatId("Avery"));
    expect(texts(card!.card)).toMatch(/REQ-\d{6} · Software request · needs approval/);
    expect(texts(card!.card)).toContain("Asked by: Riley");
    expect(button(card!.card, "approval.approve")).toBeTruthy();

    const res = await botCardAction(avery, { ...click(card!.card, "approval.approve"), activityId: card!.id });
    expect(texts(res.card)).toMatch(/Approved by Avery/);
    expect(texts(res.card)).toContain("You approved it. IT is on it.");
    expect(button(res.card, "approval.approve")).toBeUndefined();
    const a = await db.approval.findFirstOrThrow({ where: { ticketId: r.id } });
    expect(a).toMatchObject({ status: "APPROVED", decidedVia: "TEAMS", decidedById: avery.userId });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "approval.approve", entityId: r.id } });
    expect(audit.summary).toMatch(/via teams/);

    // Pressed again (an old copy of the card): it says what happened, without deciding twice.
    const again = await botCardAction(avery, click(card!.card, "approval.approve"));
    expect(texts(again.card)).toMatch(/already approved/);
  });

  it("rejecting needs a note; a decision made in the browser shows on the card", async () => {
    const avery = await person("Avery", ["APPROVER"], { teams: "installed" });
    await db.user.update({ where: { id: riley.userId }, data: { managerId: avery.userId } });
    const r = await submitRequest(riley, { item: "software", formData: { software: "Visio", reason: "Floor plans" } });
    await runTeamsJobs();
    const [card] = messages(chatId("Avery"));
    expect(await botCardAction(avery, click(card!.card, "approval.reject"))).toEqual({
      message: "Say why, so they know.",
    });

    const a = await db.approval.findFirstOrThrow({ where: { ticketId: r.id } });
    await decideApproval(avery, { approvalId: a.id, decision: "REJECTED", comment: "Use the free viewer." });
    await runTeamsJobs();
    const [after] = messages(chatId("Avery"));
    expect(after!.updateId).toBe(card!.id);
    expect(texts(after!.card)).toMatch(/Rejected by Avery/);
    expect(texts(after!.card)).toContain('"Use the free viewer."');
    expect(button(after!.card, "approval.approve")).toBeUndefined();
  });

  describe("changes", () => {
    let cab: string;
    let lee: Person;
    let kai: Person;
    const LOW = { reach: 0, service: 0, familiar: 0, tested: 0, backout: 0 };
    const HIGH = { reach: 3, service: 2, familiar: 2, tested: 2, backout: 2 };
    const change = async (riskAnswers = LOW) => {
      const c = await saveChange(sam, {
        title: "Patch the payroll server",
        reason: "Security update from the vendor.",
        riskAnswers,
        implementationPlan: "Snapshot, install the update, reboot.",
        backoutPlan: "Restore the snapshot.",
        plannedStart: "2027-01-14T22:00",
        plannedEnd: "2027-01-14T23:30",
        assigneeId: sam.userId,
      });
      await changeStatus(sam, { id: c.id, status: "AWAITING_APPROVAL" });
      return c;
    };

    beforeEach(async () => {
      cab = (await db.group.create({ data: { name: "Change approvers", source: "ENTRA" } })).id;
      lee = await person("Lee", ["APPROVER"], { groupIds: [cab], teams: "installed" });
      kai = await person("Kai", ["APPROVER"], { groupIds: [cab], teams: "installed" });
      await db.groupMember.create({ data: { groupId: cab, userId: sam.userId } }); // the implementer is in it too
      await saveChangeSettings(admin, { approvalGroupId: cab });
      clearSettingsCache();
    });

    it("every member the bot can reach gets the card; one approves, it's Scheduled, and everyone's card says who", async () => {
      const c = await change();
      await runTeamsJobs();
      // Not the implementer: they can't approve their own change.
      expect(messages(chatId("Sam"))).toEqual([]);
      const leeCard = messages(chatId("Lee"))[0]!;
      const kaiCard = messages(chatId("Kai"))[0]!;
      expect(texts(leeCard.card)).toMatch(/CHG-\d{6} · Normal change · needs approval/);
      expect(texts(leeCard.card)).toMatch(/Risk: Low/);
      expect(texts(leeCard.card)).toMatch(/Window: \{\{DATE\(2027-01-15T03:00:00Z, SHORT\)\}\}/);
      expect(texts(leeCard.card)).toContain("Implementer: Sam");

      const res = await botCardAction(lee, click(leeCard.card, "approval.approve", { comment: "Go ahead." }));
      expect(texts(res.card)).toContain("You approved it. The change is scheduled.");
      expect((await db.ticket.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("SCHEDULED");
      const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "approval.approve", entityId: c.id } });
      expect(audit).toMatchObject({ summary: expect.stringMatching(/approved by Lee via teams$/) });

      await runTeamsJobs();
      const kaiNow = messages(chatId("Kai")).find((m) => m.id === kaiCard.id)!;
      expect(texts(kaiNow.card)).toMatch(/Approved by Lee/);
      expect(button(kaiNow.card, "approval.approve")).toBeUndefined();
    });

    it("High risk: the first approver waits for a second person; the implementer can't decide", async () => {
      const c = await change(HIGH);
      await runTeamsJobs();
      const leeCard = messages(chatId("Lee"))[0]!;
      const kaiCard = messages(chatId("Kai"))[0]!;
      expect(leeCard.card).toEqual(kaiCard.card); // one card for the round's two approvals

      const first = await botCardAction(lee, click(leeCard.card, "approval.approve"));
      expect(texts(first.card)).toContain("You approved it. It's waiting for the next approval.");
      expect(texts(first.card)).toMatch(
        /You approved it\. It needs one more approval from someone else in Change approvers/,
      );
      expect(button(first.card, "approval.approve")).toBeUndefined();
      await runTeamsJobs();
      const kaiNow = messages(chatId("Kai")).find((m) => m.id === kaiCard.id)!;
      expect(texts(kaiNow.card)).toContain("Approved by Lee (1 of 2)");
      expect(button(kaiNow.card, "approval.approve")).toBeTruthy();

      // An old copy of the card pressed by the implementer: refused, said on the card.
      const own = await botCardAction(sam, click(leeCard.card, "approval.approve"));
      expect(texts(own.card)).toContain("You can't decide a change you raised or implement.");

      const second = await botCardAction(kai, click(kaiNow.card, "approval.approve"));
      expect(texts(second.card)).toContain("You approved it. The change is scheduled.");
      expect(texts(second.card)).toMatch(/Approved by Lee and Kai/);
      expect((await db.ticket.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("SCHEDULED");
    });
  });
});

describe("channel posts", () => {
  beforeEach(async () => {
    await channel("19:it@thread.tacv2", "IT");
    await channel("19:general@thread.tacv2", "General");
    await setSetting(admin, "teams.itChannel", "19:it@thread.tacv2");
    await setSetting(admin, "teams.announcementsChannel", "19:general@thread.tacv2");
    clearSettingsCache();
  });

  it("a P1 incident is posted to the IT channel and updated as it moves; a P3 isn't", async () => {
    await createTicket(riley, { title: "Mouse broken" });
    const t = await createTicket(sam, {
      title: "Email is down",
      requesterId: riley.userId,
      urgency: "HIGH",
      impact: "HIGH",
    });
    await runTeamsJobs();
    const posts = messages("19:it@thread.tacv2");
    expect(posts).toHaveLength(1);
    expect(texts(posts[0]!.card)).toMatch(/P1 incident · INC-\d{6}/);
    expect(texts(posts[0]!.card)).toContain("Email is down");
    expect(texts(posts[0]!.card)).toContain("With: Service Desk");
    expect(links(posts[0]!.card)[0]!.url).toMatch(/\/tickets\/INC-\d{6}$/);

    await updateTicket(sam, { id: t.id, assigneeId: sam.userId });
    await runTeamsJobs();
    const updated = messages("19:it@thread.tacv2");
    expect(updated).toHaveLength(1);
    expect(updated[0]!.updateId).toBe(posts[0]!.id);
    expect(texts(updated[0]!.card)).toContain("With: Sam");
    expect(messages("19:general@thread.tacv2")).toEqual([]); // not a major incident

    // Two jobs at once post it once.
    await db.teamsCard.deleteMany();
    delivered.length = 0;
    await Promise.all([updateTicketCards(t.id), updateTicketCards(t.id)]);
    expect(messages("19:it@thread.tacv2")).toHaveLength(1);
  });

  it("a major incident is broadcast in the announcements channel, and updated when it's cleared and resolved", async () => {
    const t = await createTicket(sam, { title: "Wi-Fi down at Celina", requesterId: riley.userId, urgency: "LOW" });
    await runTeamsJobs();
    expect(messages("19:general@thread.tacv2")).toEqual([]);
    expect(messages("19:it@thread.tacv2")).toEqual([]); // a P4
    await updateTicket(sam, { id: t.id, isMajorIncident: true });
    await runTeamsJobs();
    const [post] = messages("19:general@thread.tacv2");
    expect(texts(post!.card)).toMatch(/^Major incident\nWi-Fi down at Celina\nIT is working on it/);
    expect(links(post!.card)[0]!.url).toMatch(/\/portal$/);

    await updateTicket(sam, { id: t.id, isMajorIncident: false });
    await runTeamsJobs();
    expect(texts(messages("19:general@thread.tacv2")[0]!.card)).toMatch(/no longer treats this as a major incident/);

    await updateTicket(sam, { id: t.id, isMajorIncident: true });
    await changeStatus(sam, {
      id: t.id,
      status: "RESOLVED",
      resolutionCode: "Fixed",
      resolutionNotes: "Replaced the AP.",
    });
    await runTeamsJobs();
    const final = messages("19:general@thread.tacv2");
    expect(final).toHaveLength(1);
    expect(texts(final[0]!.card)).toMatch(/^Resolved\nWi-Fi down at Celina\nIT has fixed this/);
  });
});

describe("notification settings", () => {
  it("a Teams column once Teams is on: on by default for Teams users, approvals for anyone it can reach", async () => {
    const r = await getPreferences(riley);
    expect(r.teams).toEqual({ reachable: true });
    expect(r.prefs.find((p) => p.event === "ticket.replied")).toMatchObject({ TEAMS: true });
    const p = await getPreferences(pat);
    expect(p.teams).toEqual({ reachable: false });
    expect(p.prefs.find((x) => x.event === "ticket.replied")).toMatchObject({ TEAMS: false });

    await chat(pat.userId, "Pat");
    const avery = await person("Avery", ["APPROVER"], { teams: "installed" });
    const a = await getPreferences(avery);
    expect(a.prefs.find((x) => x.event === "approval.needed")).toMatchObject({ TEAMS: true });
    expect(a.prefs.find((x) => x.event === "ticket.replied")).toMatchObject({ TEAMS: false });

    // Saving the default stores nothing, so the default can still follow the person.
    await savePreferences(pat, { prefs: [{ event: "ticket.replied", channel: "TEAMS", enabled: false }] });
    expect(await db.notificationPreference.count({ where: { userId: pat.userId } })).toBe(0);

    await setSetting(admin, "teams.enabled", false);
    clearSettingsCache();
    expect((await getPreferences(riley)).teams).toBeNull();
  });
});
