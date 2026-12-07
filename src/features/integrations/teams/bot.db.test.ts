import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import type { PMDoc } from "@/features/docs/content/types";
import { savePage } from "@/features/docs/service/revisions";
import { createBook, createPage } from "@/features/docs/service/structure";
import { saveAssignmentGroup } from "@/features/tickets/service/config";
import { addComment, changeStatus, confirmFixed, createTicket, updateTicket } from "@/features/tickets/service/tickets";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { ConflictError, ForbiddenError } from "@/server/errors";
import { clearSettingsCache, setSetting } from "@/server/settings";
import { imageAttachments, saveScreenshots, screenshotName, sniffImage } from "./attachments";
import { botCardAction, botMessage, type BotOutput, type BotPerson } from "./bot";
import type { AdaptiveCardJson, CardElement } from "./cards";
import { TeamsOffError } from "./send";
import { sendItReply, ticketOfCard, trackTicketCard, updateTicketCards } from "./ticket-cards";

// ── what leaves IT Hub: queued jobs, Claude, Teams
const enqueued: Array<{ queue: string; job: string; data: unknown; opts?: { jobId?: string } }> = [];
vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async (queue: string, job: string, data: unknown, opts?: { jobId?: string }) => {
    enqueued.push({ queue, job, data, opts });
    return "job-id";
  },
}));

let aiOn = false;
let suggestion: unknown = null;
vi.mock("@/features/ai/settings", async (orig) => ({
  ...(await orig<typeof import("@/features/ai/settings")>()),
  featureOn: (_s: unknown, f: string) => aiOn && f === "teamsIntake",
}));
vi.mock("@/features/ai/provider", async (orig) => ({
  ...(await orig<typeof import("@/features/ai/provider")>()),
  claudeStructured: async () => {
    if (suggestion instanceof Error) throw suggestion;
    return { output: suggestion };
  },
}));

const delivered: Array<{ conversationId: string; activity: Record<string, unknown>; updateId?: string }> = [];
let deliverResult: string | null = "msg-new";
let deliverError: Error | undefined;
vi.mock("./send", async (orig) => ({
  ...(await orig<typeof import("./send")>()),
  deliver: async (
    target: { conversationId: string },
    activity: Record<string, unknown>,
    opts: { updateId?: string } = {},
  ) => {
    if (deliverError) throw deliverError;
    delivered.push({ conversationId: target.conversationId, activity, updateId: opts.updateId });
    return deliverResult;
  },
}));

// ── people
async function person(name: string, roles: Role[] = []): Promise<Actor & BotPerson> {
  const u = await db.user.create({ data: { email: `${name.toLowerCase()}@example.com`, name, roles } });
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: u.id,
    displayName: name,
    name,
    roles: all,
    groupIds: [],
    principalKeys: principalKeysFor(all, []),
  };
}

/** The person's chat with the bot, as a Teams install saves it. */
async function chat(p: BotPerson) {
  const conversationId = `a:chat-${p.name.toLowerCase()}`;
  return db.teamsConversationRef.create({
    data: {
      userId: p.userId,
      conversationId,
      reference: {
        serviceUrl: "http://teams.test/teams/",
        conversationId,
        tenantId: "t",
        teamsUserId: `29:${p.userId}`,
      },
    },
  });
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
    .filter((e) => e.type === "TextBlock")
    .map((e) => String(e.text));
const input = (c: unknown, id: string) => all(c).find((e) => e.id === id);
const button = (c: unknown, verb: string) => all(c).find((e) => e.type === "Action.Execute" && e.verb === verb);
const cardOf = (outs: BotOutput[]) => {
  const o = outs.find((x): x is Extract<BotOutput, { card: AdaptiveCardJson }> => "card" in x);
  if (!o) throw new Error(`no card in ${JSON.stringify(outs)}`);
  return o;
};
/** What Teams sends when a button is clicked: its data plus the card's inputs as filled in. */
function click(card: unknown, verb: string, changes: Record<string, unknown> = {}) {
  const b = button(card, verb);
  if (!b) throw new Error(`no ${verb} button`);
  const inputs = Object.fromEntries(
    all(card)
      .filter((e) => String(e.type).startsWith("Input."))
      .map((e) => [e.id, e.value ?? ""]),
  );
  return { verb, data: { ...inputs, ...changes, ...(b.data as object) } };
}

const doc = (text: string): PMDoc => ({
  type: "doc",
  content: [{ type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text }] }],
});

const km = testActor(["KNOWLEDGE_MANAGER"]);
let riley: Actor & BotPerson; // an employee who uses the bot
let pat: Actor & BotPerson; // another employee
let sam: Actor & BotPerson; // agent
let filesRoot: string;

beforeAll(async () => {
  filesRoot = await mkdtemp(join(tmpdir(), "ithub-teams-"));
  process.env.FILES_ROOT = filesRoot;
  resetConfigForTests();
});
afterAll(() => rm(filesRoot, { recursive: true, force: true }));

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  enqueued.length = 0;
  delivered.length = 0;
  deliverResult = "msg-new";
  deliverError = undefined;
  aiOn = false;
  suggestion = null;
  riley = await person("Riley Requester");
  pat = await person("Pat");
  sam = await person("Sam Agent", ["AGENT"]);
  const sd = await db.group.findFirstOrThrow({ where: { name: "Service Desk" } });
  await saveAssignmentGroup(testActor(["ADMIN"]), { id: sd.id, name: "Service Desk", memberIds: [sam.userId] });
  await setSetting(testActor(["ADMIN"]), "teams.enabled", true);
  const help = await db.shelf.findUniqueOrThrow({ where: { slug: "employee-help" } });
  const book = await createBook(km, { name: "Printing", shelfIds: [help.id] });
  const p = await createPage(km, { bookId: book.id, title: "Clearing a printer jam" });
  await savePage(km, {
    pageId: p.id,
    title: "Clearing a printer jam",
    content: doc("When the printer jams, open tray 2 and pull the paper out gently."),
    editorMode: "WYSIWYG",
    submit: false,
  });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);

describe("a message starts a ticket", () => {
  it("help articles the person may read, then the ticket to check (first line and Medium without AI)", async () => {
    const outs = await botMessage(riley, { text: "The printer jams on every page" });
    const { card } = cardOf(outs);
    expect(texts(card)[0]).toBe("These might help:");
    expect(texts(card)).toContain(
      "[Clearing a printer jam](http://localhost:3000/books/printing/page/clearing-a-printer-jam#p1)",
    );
    expect(input(card, "title")).toMatchObject({ value: "The printer jams on every page" });
    expect(input(card, "urgency")).toMatchObject({ value: "MEDIUM" });
    expect(input(card, "description")).toMatchObject({ value: "The printer jams on every page" });
    expect(texts(card).join(" ")).not.toContain("AI filled this in");
    // Incident categories, as "Parent > Child".
    const choices = (input(card, "category")!.choices as Array<{ title: string; value: string }>).map((c) => c.title);
    expect(choices).toContain("Not sure");
    expect(choices.some((c) => / > /.test(c))).toBe(true);
  });

  it("with AI on, Claude's title, category and urgency fill it in", async () => {
    aiOn = true;
    const printer = await db.category.findFirstOrThrow({
      where: { parentId: { not: null } },
      include: { parent: true },
    });
    suggestion = {
      title: "Printer jams on every page",
      category: `${printer.parent!.name} > ${printer.name}`,
      urgency: "HIGH",
    };
    const { card } = cardOf(
      await botMessage(riley, { text: "the printer jams on every page and I can't print invoices" }),
    );
    expect(input(card, "title")).toMatchObject({ value: "Printer jams on every page" });
    expect(input(card, "category")).toMatchObject({ value: `${printer.parentId}/${printer.id}` });
    expect(input(card, "urgency")).toMatchObject({ value: "HIGH" });
    expect(texts(card).join(" ")).toContain("AI filled this in");
  });

  it("when Claude fails, the plain suggestion", async () => {
    aiOn = true;
    suggestion = new Error("overloaded");
    const { card } = cardOf(await botMessage(riley, { text: "VPN drops every hour" }));
    expect(input(card, "title")).toMatchObject({ value: "VPN drops every hour" });
    expect(texts(card).join(" ")).not.toContain("AI filled this in");
  });

  it("Open ticket: a Teams ticket from the card as edited, the search counted, the card becomes the ticket", async () => {
    const { card } = cardOf(await botMessage(riley, { text: "The printer jams on every page" }));
    const cat = await db.category.findFirstOrThrow({ where: { parentId: null } });
    const r = await botCardAction(riley, {
      ...click(card, "intake.create", { title: "Printer jams", urgency: "HIGH", category: cat.id }),
      activityId: "msg-1",
    });
    const t = await db.ticket.findFirstOrThrow({ where: { requesterId: riley.userId } });
    expect(t).toMatchObject({
      title: "Printer jams",
      urgency: "HIGH",
      categoryId: cat.id,
      channel: "TEAMS",
      descriptionText: "The printer jams on every page",
    });
    expect(r.ticketId).toBe(t.id);
    expect(texts(r.card)).toContain("Sent to IT as INC-000001. I'll update this card as it moves.");
    const reply = all(r.card).find((e) => e.type === "Action.ShowCard" && e.title === "Reply")!;
    expect(button(reply.card, "ticket.reply")!.data).toEqual({ verb: "ticket.reply", ticketId: t.id });
    const d = await db.deflection.findFirstOrThrow({ where: { userId: riley.userId } });
    expect(d).toMatchObject({ outcome: "TICKET_OPENED", ticketId: t.id, query: "The printer jams on every page" });
    expect(await db.auditEvent.count({ where: { action: "ticket.create", entityId: t.id } })).toBe(1);

    // Clicked again once the card became the ticket: no second ticket.
    await chat(riley);
    await trackTicketCard(riley.userId, t.id, "msg-1");
    const again = await botCardAction(riley, { ...click(card, "intake.create"), activityId: "msg-1" });
    expect(texts(again.card)).toContain("This ticket is already open.");
    expect(await db.ticket.count()).toBe(1);
  });

  it("a title that's too short is refused on the card", async () => {
    const { card } = cardOf(await botMessage(riley, { text: "Outlook keeps asking for my password" }));
    const r = await botCardAction(riley, click(card, "intake.create", { title: "x" }));
    expect(r).toEqual({ message: "Give it a short title (at least 3 characters)." });
    expect(await db.ticket.count()).toBe(0);
  });

  it("This solved it: a deflection, no ticket", async () => {
    const { card } = cardOf(await botMessage(riley, { text: "The printer jams on every page" }));
    const r = await botCardAction(riley, click(card, "deflect.solved"));
    expect(texts(r.card)[0]).toBe("Glad that helped.");
    const d = await db.deflection.findFirstOrThrow({ where: { userId: riley.userId } });
    expect(d.outcome).toBe("SOLVED");
    expect(d.solvedByPageId).toEqual(expect.any(String));
    expect(await db.ticket.count()).toBe(0);
  });

  it("Cancel sends nothing", async () => {
    const { card } = cardOf(await botMessage(riley, { text: "Monitor flickers" }));
    expect(texts((await botCardAction(riley, click(card, "intake.cancel"))).card)[0]).toBe("Cancelled.");
    expect(await db.ticket.count()).toBe(0);
  });

  it("their open tickets are offered: the message is added to one instead", async () => {
    const t = await createTicket(riley, { title: "Printer jams" });
    const { card } = cardOf(await botMessage(riley, { text: "It's doing it again on tray 3" }));
    const add = all(card).find((e) => e.verb === "intake.add")!;
    expect(add.title).toBe(`Add it to ${t.key}`);
    const r = await botCardAction(riley, click(card, "intake.add"));
    expect(r.ticketId).toBe(t.id);
    expect(texts(r.card)).toContain("Added to the ticket.");
    const c = await db.ticketComment.findFirstOrThrow({ where: { ticketId: t.id } });
    expect(c).toMatchObject({ channel: "TEAMS", visibility: "PUBLIC", bodyText: "It's doing it again on tray 3" });
  });

  it("commands: help, hello, thanks, new on its own", async () => {
    expect(await botMessage(riley, { text: "help" })).toEqual([{ text: expect.stringMatching(/^Hi Riley\. Tell me/) }]);
    expect(await botMessage(riley, { text: "hello" })).toEqual([{ text: expect.stringMatching(/^Hi Riley\./) }]);
    expect(await botMessage(riley, { text: "thanks!" })).toEqual([{ text: "You're welcome." }]);
    expect(await botMessage(riley, { text: "/new" })).toEqual([
      { text: "Tell me what's wrong, in a sentence or two. You can paste a screenshot too." },
    ]);
  });

  it("someone whose account is turned off is told to call IT", async () => {
    await db.user.update({ where: { id: riley.userId }, data: { isActive: false } });
    expect(await botMessage(riley, { text: "help" })).toEqual([
      { text: "Your IT Hub account is turned off. Please call IT." },
    ]);
  });
});

describe("status and mytickets", () => {
  it("status KEY: the ticket's card; someone else's ticket isn't found", async () => {
    const t = await createTicket(riley, { title: "VPN drops" });
    const [out] = await botMessage(riley, { text: `status ${t.key}` });
    expect(out).toMatchObject({ ticketId: t.id });
    expect(texts((out as { card: unknown }).card)).toContain("VPN drops");

    const theirs = await botMessage(pat, { text: `status ${t.key}` });
    expect(theirs[0]).toEqual({
      text: `I couldn't find a ticket of yours called "${t.key}". Here are your open ones:`,
    });
    expect(texts(cardOf(theirs).card)).toContain("You have no open tickets.");
    expect(cardOf(theirs).ticketId).toBeUndefined();
  });

  it("a bare key works; agents see any ticket", async () => {
    const t = await createTicket(riley, { title: "VPN drops" });
    expect(cardOf(await botMessage(riley, { text: t.key })).ticketId).toBe(t.id);
    expect(cardOf(await botMessage(sam, { text: `/status ${t.key}` })).ticketId).toBe(t.id);
  });

  it("mytickets: their open tickets with Show, which sends the ticket's card", async () => {
    const a = await createTicket(riley, { title: "VPN drops" });
    await createTicket(riley, { title: "New monitor", type: "SERVICE_REQUEST" });
    await createTicket(pat, { title: "Not Riley's" });
    const { card } = cardOf(await botMessage(riley, { text: "mytickets" }));
    expect(texts(card).filter((t) => t.startsWith("**"))).toEqual([
      "**REQ-000001** New monitor",
      `**${a.key}** VPN drops`,
    ]);
    const r = await botCardAction(riley, { verb: "ticket.show", data: { verb: "ticket.show", ticketId: a.id } });
    expect(texts(r.card)).toContain("Your open tickets");
    expect(r.send).toEqual([{ card: expect.any(Object), ticketId: a.id }]);
    // Not theirs: refused.
    const other = await db.ticket.findFirstOrThrow({ where: { requesterId: pat.userId } });
    expect(await botCardAction(riley, { verb: "ticket.show", data: { ticketId: other.id } })).toEqual({
      message: "That ticket isn't available any more.",
    });
  });
});

describe("the ticket card's buttons", () => {
  async function resolve(id: string) {
    await changeStatus(sam, {
      id,
      status: "RESOLVED",
      resolutionCode: "Fixed",
      resolutionNotes: "Replaced the roller",
    });
  }

  it("Reply, Still not working, It's fixed and the rating, as the requester through the ticket service", async () => {
    const t = await createTicket(riley, { title: "Printer jams" }, { channel: "TEAMS" });
    // Reply
    const replied = await botCardAction(riley, {
      verb: "ticket.reply",
      data: { verb: "ticket.reply", ticketId: t.id, reply: "It's tray 2" },
    });
    expect(texts(replied.card)).toContain("Your reply was sent.");
    expect(await db.ticketComment.findFirst({ where: { ticketId: t.id, channel: "TEAMS" } })).toMatchObject({
      bodyText: "It's tray 2",
      visibility: "PUBLIC",
    });

    // Resolved: the card asks.
    await resolve(t.id);
    const { card } = cardOf(await botMessage(riley, { text: `status ${t.key}` }));
    expect(texts(card)).toEqual(
      expect.arrayContaining(["Replaced the roller", "Is it working now?", "How did we do?"]),
    );

    // Still not working: reopened.
    const reopened = await botCardAction(riley, click(card, "ticket.reopen", { reply: "Jammed again" }));
    expect(texts(reopened.card)).toContain("Sent. The ticket is open again.");
    expect((await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("IN_PROGRESS");

    // Resolved again: It's fixed closes it.
    await resolve(t.id);
    const fixed = await botCardAction(riley, { verb: "ticket.fixed", data: { ticketId: t.id } });
    expect(texts(fixed.card)).toContain("Thanks. The ticket is closed.");
    const closed = await db.ticket.findUniqueOrThrow({ where: { id: t.id } });
    expect(closed.status).toBe("CLOSED");
    expect(
      await db.auditEvent.findFirst({
        where: { entityId: t.id, action: "ticket.status", actorId: riley.userId },
        orderBy: { occurredAt: "desc" },
      }),
    ).toMatchObject({ summary: expect.stringContaining("the requester confirmed it's fixed") });

    // The rating.
    const rated = await botCardAction(riley, click(fixed.card, "ticket.rate", { score: "4" }));
    expect(texts(rated.card)).toEqual(
      expect.arrayContaining(["Thanks for the rating.", "You rated it 4 out of 5. Thanks."]),
    );
    expect((await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).csatScore).toBe(4);
  });

  it("only the requester may say it's fixed; nothing to confirm before IT resolves it", async () => {
    const t = await createTicket(riley, { title: "Printer jams", ccUserIds: [pat.userId] });
    await expect(confirmFixed(riley, { ticketId: t.id })).rejects.toThrow(ConflictError);
    expect(await botCardAction(riley, { verb: "ticket.fixed", data: { ticketId: t.id } })).toEqual({
      message: "IT hasn't marked it fixed yet.",
    });
    await resolve(t.id);
    await expect(confirmFixed(pat, { ticketId: t.id })).rejects.toThrow(ForbiddenError);
    expect(await botCardAction(pat, { verb: "ticket.fixed", data: { ticketId: t.id } })).toEqual({
      message: "You can't do that on this ticket any more.",
    });
    // Confirming twice is harmless.
    await confirmFixed(riley, { ticketId: t.id });
    expect(await confirmFixed(riley, { ticketId: t.id })).toEqual({ status: "CLOSED" });
  });

  it("a reply to a closed ticket opens a new one, and the card becomes it", async () => {
    const t = await createTicket(riley, { title: "Printer jams" });
    await resolve(t.id);
    await confirmFixed(riley, { ticketId: t.id });
    const r = await botCardAction(riley, {
      verb: "ticket.reply",
      data: { ticketId: t.id, reply: "It's back" },
    });
    const fresh = await db.ticket.findFirstOrThrow({ where: { id: { not: t.id } } });
    expect(fresh).toMatchObject({ channel: "TEAMS", title: "Re: Printer jams" });
    expect(r.ticketId).toBe(fresh.id);
    expect(texts(r.card)).toContain("That ticket was closed, so I opened INC-000002 for this.");
  });

  it("an empty reply and an unknown button are refused politely", async () => {
    const t = await createTicket(riley, { title: "Printer jams" });
    expect(await botCardAction(riley, { verb: "ticket.reply", data: { ticketId: t.id, reply: "  " } })).toEqual({
      message: "Write something first.",
    });
    for (const verb of ["ticket.unknown", "approval.approve"])
      expect(await botCardAction(riley, { verb, data: {} })).toEqual({
        message: "That button doesn't work any more. Message me to start again.",
      });
  });
});

describe("screenshots", () => {
  it("only Teams' own image addresses, on the conversation's host", () => {
    const svc = "https://smba.trafficmanager.net/amer/";
    expect(
      imageAttachments(
        [
          {
            contentType: "image/*",
            contentUrl: "https://smba.trafficmanager.net/amer/v3/attachments/a/views/original",
          },
          { contentType: "image/*", contentUrl: "https://evil.example.com/v3/attachments/b/views/original" },
          { contentType: "text/html", contentUrl: "https://smba.trafficmanager.net/amer/x" },
          {
            contentType: "image/png",
            contentUrl: "https://smba.trafficmanager.net/amer/v3/attachments/a/views/original",
          },
          { contentType: "image/png", contentUrl: "not a url" },
        ],
        svc,
      ),
    ).toEqual([{ url: "https://smba.trafficmanager.net/amer/v3/attachments/a/views/original" }]);
  });

  it("knows a picture by its bytes, and names it", () => {
    expect(sniffImage(PNG)).toEqual({ type: "image/png", ext: "png" });
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ type: "image/jpeg", ext: "jpg" });
    expect(sniffImage(Buffer.from("<svg>"))).toBeNull();
    expect(screenshotName(undefined, 2, "png")).toBe("Screenshot 2.png");
    expect(screenshotName("error/dialog.jpeg", 1, "png")).toBe("errordialog.png");
  });

  it("downloaded with the bot's token, stored as the person's upload, attached to the ticket they open", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const fetchFn = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      if (String(url).endsWith("/bad/views/original")) return new Response("not a picture", { status: 200 });
      return new Response(PNG, { status: 200, headers: { "content-type": "image/*" } });
    }) as typeof fetch;
    const base = "http://teams.test/teams/v3/attachments";
    const outs = await botMessage(
      riley,
      { text: "", images: [{ url: `${base}/good/views/original` }, { url: `${base}/bad/views/original` }] },
      { botToken: async () => "bot-token", fetchFn },
    );
    expect(calls.map((c) => c.auth)).toEqual(["Bearer bot-token", "Bearer bot-token"]);
    expect(outs[0]).toEqual({ text: expect.stringContaining("I couldn't attach a picture") });
    const { card } = cardOf(outs);
    expect(input(card, "title")).toMatchObject({ value: "Screenshot from Teams" });
    expect(texts(card)).toContain("Attached: Screenshot 1.png");
    const file = await db.attachment.findFirstOrThrow({ where: { uploadedById: riley.userId } });
    expect(file).toMatchObject({ filename: "Screenshot 1.png", contentType: "image/png", ticketId: null });

    await botCardAction(riley, click(card, "intake.create", { description: "Error on start-up" }));
    const t = await db.ticket.findFirstOrThrow();
    expect((await db.attachment.findUniqueOrThrow({ where: { id: file.id } })).ticketId).toBe(t.id);
  });

  it("someone else's file can't be pulled into a ticket from a card", async () => {
    const r = await saveScreenshots(
      pat,
      [{ url: "http://teams.test/teams/v3/attachments/x/views/original" }],
      async () => "t",
      (async () => new Response(PNG)) as typeof fetch,
    );
    const { card } = cardOf(await botMessage(riley, { text: "Printer jams" }));
    await botCardAction(riley, click(card, "intake.create", { fileIds: r.files.map((f) => f.id) }));
    expect((await db.attachment.findUniqueOrThrow({ where: { id: r.files[0]!.id } })).ticketId).toBeNull();
  });
});

describe("the ticket's card in the chat", () => {
  it("one card per ticket per chat: moving it returns the old one; a message shows one ticket", async () => {
    await chat(riley);
    const a = await createTicket(riley, { title: "Ticket A" });
    const b = await createTicket(riley, { title: "Ticket B" });
    expect(await trackTicketCard(riley.userId, a.id, "msg-1")).toBeNull();
    expect(await trackTicketCard(riley.userId, a.id, "msg-1")).toBeNull();
    expect(await trackTicketCard(riley.userId, a.id, "msg-2")).toEqual({ activityId: "msg-1" });
    expect(await ticketOfCard(riley.userId, "msg-2")).toBe(a.id);
    // msg-2 now shows B (a reply to a closed ticket became a new one): A has no card left.
    await trackTicketCard(riley.userId, b.id, "msg-2");
    expect(await db.teamsCard.findMany({ select: { ticketId: true, activityId: true } })).toEqual([
      { ticketId: b.id, activityId: "msg-2" },
    ]);
    expect(await ticketOfCard(pat.userId, "msg-2")).toBeNull();
  });

  it("no chat saved: nothing tracked", async () => {
    const a = await createTicket(riley, { title: "Ticket A" });
    expect(await trackTicketCard(riley.userId, a.id, "msg-1")).toBeNull();
    expect(await db.teamsCard.count()).toBe(0);
  });

  it("changes to a ticket with a card queue its update; IT's public reply queues the message", async () => {
    await chat(riley);
    const t = await createTicket(riley, { title: "Printer jams" });
    const other = await createTicket(riley, { title: "No card" });
    await trackTicketCard(riley.userId, t.id, "msg-1");
    enqueued.length = 0;
    await updateTicket(sam, { id: t.id, assigneeId: sam.userId });
    await addComment(sam, { ticketId: t.id, bodyHtml: "<p>On my way</p>" });
    await addComment(sam, { ticketId: t.id, bodyHtml: "<p>note</p>", visibility: "INTERNAL" });
    await addComment(sam, { ticketId: other.id, bodyHtml: "<p>Hello</p>" });
    const teams = enqueued.filter((e) => e.queue === "teams");
    expect(
      teams.filter((e) => e.job === "ticketCard").every((e) => (e.data as { ticketId: string }).ticketId === t.id),
    ).toBe(true);
    expect(teams.filter((e) => e.job === "ticketCard").length).toBeGreaterThanOrEqual(3);
    expect(teams.find((e) => e.job === "ticketCard")!.opts?.jobId).toMatch(new RegExp(`^card-${t.id}-\\d+$`));
    expect(teams.filter((e) => e.job === "ticketReply")).toHaveLength(1);

    // Teams off: nothing.
    await setSetting(testActor(["ADMIN"]), "teams.enabled", false);
    clearSettingsCache();
    enqueued.length = 0;
    await addComment(sam, { ticketId: t.id, bodyHtml: "<p>Again</p>" });
    expect(enqueued.filter((e) => e.queue === "teams")).toEqual([]);
  });

  it("the worker redraws each card for the person whose chat it's in; a deleted message is forgotten", async () => {
    const ref = await chat(riley);
    const t = await createTicket(riley, { title: "Printer jams" });
    await trackTicketCard(riley.userId, t.id, "msg-1");
    await changeStatus(sam, { id: t.id, status: "IN_PROGRESS" });
    await updateTicketCards(t.id);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ conversationId: ref.conversationId, updateId: "msg-1" });
    const card = (delivered[0]!.activity.attachments as Array<{ content: unknown }>)[0]!.content;
    expect(all(card).find((e) => e.type === "FactSet")!.facts).toEqual(
      expect.arrayContaining([{ title: "Status", value: "In progress" }]),
    );

    // Teams turned off since the change: nothing to update, and no retries. Other failures retry.
    deliverError = new TeamsOffError();
    await expect(updateTicketCards(t.id)).resolves.toBeUndefined();
    deliverError = new Error("Teams is down");
    await expect(updateTicketCards(t.id)).rejects.toThrow("Teams is down");
    deliverError = undefined;

    deliverResult = null; // Teams: 404, they deleted it
    await updateTicketCards(t.id);
    expect(await db.teamsCard.count()).toBe(0);
  });

  it("IT's reply arrives as a message for everyone with the card but its author, and only from IT", async () => {
    await chat(riley);
    await chat(sam);
    const t = await createTicket(riley, { title: "Printer jams" });
    await trackTicketCard(riley.userId, t.id, "msg-1");
    await trackTicketCard(sam.userId, t.id, "msg-9");
    const it = await addComment(sam, { ticketId: t.id, bodyHtml: "<p>Try **tray 3**</p>" });
    await sendItReply(it.commentId);
    expect(delivered).toEqual([
      {
        conversationId: "a:chat-riley requester",
        activity: {
          type: "message",
          textFormat: "plain",
          text: "Sam Agent in IT replied on INC-000001 (Printer jams):\n\nTry **tray 3**",
        },
        updateId: undefined,
      },
    ]);
    delivered.length = 0;
    const own = await addComment(riley, { ticketId: t.id, bodyHtml: "<p>Thanks</p>" });
    await sendItReply(own.commentId);
    const note = await addComment(sam, { ticketId: t.id, bodyHtml: "<p>internal</p>", visibility: "INTERNAL" });
    await sendItReply(note.commentId);
    expect(delivered).toEqual([]);
  });
});
