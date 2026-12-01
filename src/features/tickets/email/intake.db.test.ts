import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import type { GraphAttachment, GraphMailClient, GraphMessage } from "@/features/integrations/entra/mail";
import type { GraphUser } from "@/features/integrations/entra/graph";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, systemActor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { clearSettingsCache, setSetting } from "@/server/settings";
import { addComment, createTicket } from "../service/tickets";
import { LOOP_LIMIT, pollMailbox, restartIntake } from "./intake";
import { sendQueuedEmail } from "./outgoing";
import { listReviewQueue, reviewEmail } from "./review";

const enqueued: Array<{ queue: string; job: string; data: unknown }> = [];
vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async (queue: string, job: string, data: unknown) => {
    enqueued.push({ queue, job, data });
    return "job-id";
  },
}));

const MAILBOX = "helpdesk@mercerlandmark.com";

/** An in-memory help desk mailbox behind the GraphMailClient interface. */
function fakeMailbox(directory: Record<string, GraphUser> = {}) {
  const messages = new Map<string, GraphMessage & { attachments?: GraphAttachment[] }>();
  let pending: string[] = [];
  const moved: string[] = [];
  const sent: string[] = [];
  let n = 0;
  const client: GraphMailClient = {
    inboxDelta: async () => {
      const ids = pending;
      pending = [];
      return { ids, deltaLink: `delta-${n}` };
    },
    getMessage: async (_mb, id) => messages.get(id) ?? null,
    listAttachments: async (_mb, id) => messages.get(id)?.attachments ?? [],
    ensureFolder: async () => "folder-it-hub",
    moveMessage: async (_mb, id) => {
      moved.push(id);
    },
    sendMime: async (_mb, mime) => {
      sent.push(mime);
    },
    findUser: async (address) => directory[address] ?? null,
    inboxAccess: async () => "ok",
    otherMailboxes: async () => [],
  };
  function deliver(m: {
    from: string;
    subject: string;
    html?: string;
    cc?: string[];
    headers?: Array<{ name: string; value: string }>;
    conversationId?: string;
    attachments?: GraphAttachment[];
  }) {
    const id = `msg-${++n}`;
    messages.set(id, {
      id,
      subject: m.subject,
      from: { emailAddress: { name: m.from, address: m.from } },
      toRecipients: [{ emailAddress: { address: MAILBOX } }],
      ccRecipients: (m.cc ?? []).map((address) => ({ emailAddress: { address } })),
      body: { contentType: "html", content: m.html ?? "<p>Hello</p>" },
      internetMessageId: `<${id}@mail.example>`,
      internetMessageHeaders: [{ name: "Message-ID", value: `<${id}@mail.example>` }, ...(m.headers ?? [])],
      conversationId: m.conversationId ?? `conv-${id}`,
      receivedDateTime: new Date().toISOString(),
      hasAttachments: !!m.attachments?.length,
      attachments: m.attachments,
    });
    pending.push(id);
    return id;
  }
  return { client, deliver, moved, sent };
}

async function person(email: string, name: string, roles: Role[] = []): Promise<Actor> {
  const u = await db.user.create({ data: { email, name, roles } });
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

let filesRoot: string;
let riley: Actor;
let alex: Actor;
let box: ReturnType<typeof fakeMailbox>;

beforeAll(async () => {
  filesRoot = await mkdtemp(join(tmpdir(), "ithub-email-"));
  process.env.FILES_ROOT = filesRoot;
  resetConfigForTests();
});
afterAll(() => rm(filesRoot, { recursive: true, force: true }));

beforeEach(async () => {
  enqueued.length = 0;
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  const sys = systemActor();
  await setSetting(sys, "email.mailbox", MAILBOX);
  await setSetting(sys, "email.companyDomains", ["mercerlandmark.com"]);
  await setSetting(sys, "email.enabled", true);
  await restartIntake(new Date(Date.now() - 1000));
  riley = await person("riley@mercerlandmark.com", "Riley Requester");
  alex = await person("alex@mercerlandmark.com", "Alex Agent", ["AGENT"]);
  box = fakeMailbox({
    "nina@mercerlandmark.com": {
      id: "B0000000-0000-4000-8000-000000000001",
      displayName: "Nina Newhire",
      mail: "nina@mercerlandmark.com",
      accountEnabled: true,
      userType: "Member",
      jobTitle: "Grain merchandiser",
    },
  });
});

const poll = () => pollMailbox({ client: box.client });

describe("email intake", () => {
  it("does nothing while email is off", async () => {
    await setSetting(systemActor(), "email.enabled", false);
    box.deliver({ from: riley.displayName, subject: "x" });
    expect(await poll()).toMatchObject({ skipped: "off" });
    expect(await db.emailMessage.count()).toBe(0);
  });

  it("turns a new email into a ticket, copies people, and files the message", async () => {
    const id = box.deliver({
      from: "riley@mercerlandmark.com",
      subject: "FW: Printer on floor 2 is jammed",
      html: `<div>Paper jam again.</div><div id="Signature">Riley</div>`,
      cc: ["alex@mercerlandmark.com", "vendor@printers.example"],
    });
    expect(await poll()).toMatchObject({ processed: 1, outcomes: { NEW_TICKET: 1 } });
    const t = await db.ticket.findFirstOrThrow({ include: { participants: true } });
    expect(t).toMatchObject({
      channel: "EMAIL",
      requesterId: riley.userId,
      title: "Printer on floor 2 is jammed",
      descriptionText: "Paper jam again.",
      emailConversationId: `conv-${id}`,
    });
    expect(t.participants.map((p) => p.userId ?? p.email).sort()).toEqual(
      [alex.userId, "vendor@printers.example"].sort(),
    );
    expect(await db.emailMessage.findFirstOrThrow({ where: { direction: "INBOUND" } })).toMatchObject({
      status: "NEW_TICKET",
      ticketId: t.id,
      graphMessageId: id,
      bodyCut: true,
    });
    expect(box.moved).toEqual([id]);
    // The next poll has nothing new.
    expect(await poll()).toMatchObject({ processed: 0 });
  });

  it("threads replies: by the key in the subject, by In-Reply-To, by conversation", async () => {
    box.deliver({ from: "riley@mercerlandmark.com", subject: "VPN keeps dropping" });
    await poll();
    const t = await db.ticket.findFirstOrThrow();
    const key = `INC-${String(t.number).padStart(6, "0")}`;

    box.deliver({
      from: "riley@mercerlandmark.com",
      subject: `RE: [${key}] VPN keeps dropping`,
      html: "<p>Again at 10:05.</p>",
    });
    // Our reply goes out; the requester answers it from a client that drops the subject key.
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>Which network were you on?</p>" });
    const out = await db.emailMessage.findFirstOrThrow({ where: { direction: "OUTBOUND" } });
    box.deliver({
      from: "riley@mercerlandmark.com",
      subject: "Re: VPN",
      html: "<p>Home Wi-Fi.</p>",
      headers: [{ name: "In-Reply-To", value: out.internetMessageId! }],
    });
    box.deliver({
      from: "riley@mercerlandmark.com",
      subject: "one more thing",
      html: "<p>It's fine on the hotspot.</p>",
      conversationId: t.emailConversationId!,
    });
    expect(await poll()).toMatchObject({ processed: 3, outcomes: { THREADED: 3 } });
    const replies = await db.ticketComment.findMany({
      where: { ticketId: t.id, channel: "EMAIL" },
      orderBy: { createdAt: "asc" },
    });
    expect(replies.map((r) => r.bodyText)).toEqual(["Again at 10:05.", "Home Wi-Fi.", "It's fine on the hotspot."]);
    expect(replies.every((r) => r.authorId === riley.userId)).toBe(true);
    expect(await db.ticket.count()).toBe(1);
  });

  it("adds company people from the directory; strangers go to the review queue", async () => {
    box.deliver({ from: "nina@mercerlandmark.com", subject: "Can't log in to AgVantage" });
    box.deliver({ from: "sales@spam.example", subject: "Great deals on toner" });
    box.deliver({ from: "ghost@mercerlandmark.com", subject: "Not in the directory" });
    expect(await poll()).toMatchObject({ outcomes: { NEW_TICKET: 1, REVIEW_QUEUE: 2 } });
    const nina = await db.user.findFirstOrThrow({ where: { email: "nina@mercerlandmark.com" } });
    expect(nina).toMatchObject({ name: "Nina Newhire", kind: "ENTRA", jobTitle: "Grain merchandiser" });
    expect(await db.ticket.findFirstOrThrow()).toMatchObject({ requesterId: nina.id });
    const queue = await listReviewQueue(alex);
    expect(queue.map((q) => q.from).sort()).toEqual(["ghost@mercerlandmark.com", "sales@spam.example"]);
    expect(queue[0]!.reason).toMatch(/isn't in IT Hub/);
  });

  it("skips automatic replies, bounces and its own mail", async () => {
    box.deliver({ from: "riley@mercerlandmark.com", subject: "Automatic reply: [INC-000001] VPN" });
    box.deliver({ from: "MAILER-DAEMON@mx.example", subject: "Undeliverable: hello" });
    box.deliver({ from: MAILBOX, subject: "[INC-000001] VPN" });
    box.deliver({ from: "riley@mercerlandmark.com", subject: "x", headers: [{ name: "X-ITHub", value: "1" }] });
    expect(await poll()).toMatchObject({
      outcomes: { IGNORED_AUTO_REPLY: 1, IGNORED_BOUNCE: 1, IGNORED_LOOP: 2 },
    });
    expect(await db.ticket.count()).toBe(0);
    expect(box.moved).toHaveLength(4);
  });

  it("the loop guard holds a flood from one sender for review", async () => {
    for (let i = 0; i <= LOOP_LIMIT; i++) box.deliver({ from: "riley@mercerlandmark.com", subject: `Alert ${i}` });
    const r = await poll();
    expect(r.outcomes).toMatchObject({ NEW_TICKET: LOOP_LIMIT, REVIEW_QUEUE: 1 });
    expect((await db.emailMessage.findFirstOrThrow({ where: { status: "REVIEW_QUEUE" } })).reason).toMatch(
      /loop guard/,
    );
  });

  it("stores attachments and inline images on the ticket", async () => {
    box.deliver({
      from: "riley@mercerlandmark.com",
      subject: "Error on screen",
      html: `<p>See this:</p><p><img src="cid:shot1@x"></p>`,
      attachments: [
        {
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: "a1",
          name: "screen.png",
          contentType: "image/png",
          isInline: true,
          contentId: "<shot1@x>",
          contentBytes: Buffer.from("png-bytes").toString("base64"),
        },
        {
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: "a2",
          name: "log.txt",
          contentType: "text/plain",
          isInline: false,
          contentBytes: Buffer.from("log").toString("base64"),
        },
      ],
    });
    await poll();
    const t = await db.ticket.findFirstOrThrow({ include: { attachments: true } });
    expect(t.attachments.map((a) => a.filename).sort()).toEqual(["log.txt", "screen.png"]);
    const img = t.attachments.find((a) => a.filename === "screen.png")!;
    expect(t.descriptionHtml).toContain(`src="/api/files/${img.id}"`);
    expect(enqueued.filter((j) => j.job === "scan")).toHaveLength(2);
  });
});

describe("the review queue", () => {
  it("turns an email into a ticket for the person an agent picks, or onto a ticket, or away", async () => {
    box.deliver({
      from: "pat.contractor@gmail.example",
      subject: "Badge reader at Celina",
      html: "<p>Door 3 won't open.</p>",
    });
    box.deliver({ from: "vendor@printers.example", subject: "Re: toner order", html: "<p>Shipped today.</p>" });
    box.deliver({ from: "sales@spam.example", subject: "Deals" });
    await poll();
    const [spam, vendor, badge] = await listReviewQueue(alex);
    await expect(listReviewQueue(riley)).rejects.toThrow();

    const r1 = await reviewEmail(alex, { action: "ticket", id: badge!.id, requesterId: riley.userId });
    const t = await db.ticket.findFirstOrThrow({
      where: { title: "Badge reader at Celina" },
      include: { participants: true },
    });
    expect(r1).toMatchObject({ status: "NEW_TICKET", key: expect.stringMatching(/^INC-/) });
    expect(t.requesterId).toBe(riley.userId);
    expect(t.participants.map((p) => p.email)).toContain("pat.contractor@gmail.example");

    const toner = await createTicket(alex, { title: "Order toner", requesterId: riley.userId });
    await reviewEmail(alex, { action: "reply", id: vendor!.id, ticket: toner.key });
    const c = await db.ticketComment.findFirstOrThrow({ where: { ticketId: toner.id, channel: "EMAIL" } });
    expect(c).toMatchObject({ authorId: null, authorEmail: "vendor@printers.example", bodyText: "Shipped today." });

    await reviewEmail(alex, { action: "discard", id: spam!.id });
    expect(await listReviewQueue(alex)).toEqual([]);
    await expect(reviewEmail(alex, { action: "discard", id: spam!.id })).rejects.toThrow(/already dealt with/);
  });
});

describe("outgoing mail", () => {
  it("an agent's reply is emailed with the key and threading headers, then sent", async () => {
    box.deliver({ from: "riley@mercerlandmark.com", subject: "Monitor flickers", cc: ["vendor@printers.example"] });
    await poll();
    const t = await db.ticket.findFirstOrThrow();
    const inbound = await db.emailMessage.findFirstOrThrow({ where: { direction: "INBOUND" } });
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>Which monitor model is it?</p>" });
    // Internal notes never go out.
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>Probably the dock.</p>", visibility: "INTERNAL" });

    // The "we've received it" email went first; then the reply, answering the requester's email.
    const all = await db.emailMessage.findMany({ where: { direction: "OUTBOUND" }, orderBy: { createdAt: "asc" } });
    expect(all[0]!.bodyHtml).toContain("We've received your ticket");
    const out = all.filter((m) => m.subject.startsWith("Re:"));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      status: "QUEUED",
      toAddresses: ["riley@mercerlandmark.com"],
      ccAddresses: ["vendor@printers.example"],
      subject: `Re: [INC-${String(t.number).padStart(6, "0")}] Monitor flickers`,
      inReplyTo: inbound.internetMessageId,
    });
    expect(enqueued).toContainEqual({ queue: "email", job: "send", data: { emailId: out[0]!.id } });

    expect(await sendQueuedEmail(out[0]!.id, { client: box.client })).toBe("sent");
    expect(box.sent[0]).toContain(`In-Reply-To: ${inbound.internetMessageId}`);
    expect(box.sent[0]).toContain(`Message-ID: ${out[0]!.internetMessageId}`);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: out[0]!.id } })).status).toBe("SENT");
  });

  it("nothing is queued while email is off; a failed send is retried, then marked failed", async () => {
    await setSetting(systemActor(), "email.enabled", false);
    const t = await createTicket(alex, { title: "Phone", requesterId: riley.userId });
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>Hi</p>" });
    expect(await db.emailMessage.count()).toBe(0);

    await setSetting(systemActor(), "email.enabled", true);
    await addComment(alex, { ticketId: t.id, bodyHtml: "<p>Hi again</p>" });
    const out = await db.emailMessage.findFirstOrThrow({ where: { direction: "OUTBOUND" } });
    const failing = { ...box.client, sendMime: async () => Promise.reject(new Error("Graph POST failed: HTTP 403")) };
    await expect(sendQueuedEmail(out.id, { client: failing })).rejects.toThrow(/403/);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: out.id } })).status).toBe("QUEUED");
    expect(await sendQueuedEmail(out.id, { client: failing, finalAttempt: true })).toBe("failed");
    expect(await db.emailMessage.findUniqueOrThrow({ where: { id: out.id } })).toMatchObject({
      status: "FAILED",
      reason: expect.stringContaining("403"),
    });
  });
});
