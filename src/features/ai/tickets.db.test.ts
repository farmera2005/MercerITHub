import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import type { PMDoc } from "@/features/docs/content/types";
import { savePage } from "@/features/docs/service/revisions";
import { createBook, createPage } from "@/features/docs/service/structure";
import { addComment, changeStatus, createTicket } from "@/features/tickets/service/tickets";
import { principalKeysFor, systemActor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";
import { reindexAll } from "./indexing";
import { onTicketCreated, onTicketResolved, onTicketSummary, type TriageOutput } from "./tickets";

const enqueued = vi.hoisted(() => [] as Array<{ job: string; data: unknown }>);
vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async (_q: string, job: string, data: unknown) => {
    enqueued.push({ job, data });
    return "job-id";
  },
}));

/** AI on tickets (PLAN.md §12.2) against the AI stand-in. */
const PORT = 4760;
const URL_ = `http://localhost:${PORT}`;
let proc: ChildProcess;
let requester: Actor;
let agent: Actor;

const sent = async () => JSON.stringify(await (await fetch(`${URL_}/_test/requests`)).json());
const html = (t: string) => `<p>${t}</p>`;

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  process.env.AI_ANTHROPIC_URL = URL_;
  process.env.AI_VOYAGE_URL = URL_;
  resetConfigForTests();
  proc = spawn(process.execPath, ["docker/dev/ai/server.mjs"], {
    env: { ...process.env, AI_STANDIN_PORT: String(PORT) },
    stdio: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${URL_}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 100));
  }
}, 30_000);
afterAll(() => proc?.kill());

async function setAi(extra: (tx: Parameters<Parameters<typeof mutate>[1]>[0]) => Promise<unknown> = async () => {}) {
  const sys = systemActor();
  await mutate(sys, async (tx) => {
    await setStoredSecret(tx, sys, "anthropic_api_key", "test-key");
    await setStoredSecret(tx, sys, "voyage_api_key", "test-key");
    await writeSetting(tx, sys, "ai.enabled", true);
    await extra(tx);
  });
  clearSettingsCache();
}

const person = (id: string, roles: Actor["roles"]): Actor => ({
  kind: "user",
  userId: id,
  displayName: "x",
  roles: ["REQUESTER", ...roles],
  groupIds: [],
  principalKeys: principalKeysFor(["REQUESTER", ...roles], []),
});

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  enqueued.length = 0;
  await setAi();
  const site = await db.site.create({ data: { name: "Celina" } });
  const r = await db.user.create({ data: { email: "riley@ithub.test", name: "Riley", siteId: site.id } });
  const a = await db.user.create({ data: { email: "alex@ithub.test", name: "Alex", roles: ["AGENT"] } });
  requester = person(r.id, []);
  agent = person(a.id, ["AGENT"]);
  await fetch(`${URL_}/_test/reset`, { method: "POST" });
});

const suggestion = (ticketId: string, feature: "TRIAGE" | "DUPLICATES" | "SUMMARY" | "RECOMMENDATION") =>
  db.aiSuggestion.findFirst({ where: { ticketId, feature } });

describe("on create", () => {
  it("queues the AI job; triage picks only offered values, masked, with the ticket marked as data", async () => {
    const t = await createTicket(requester, {
      type: "INCIDENT",
      title: "Label printer jams in the scale house",
      descriptionHtml: html("The Zebra printer jams on every label. The kiosk password: Wheat#2026 still works."),
      urgency: "HIGH",
    });
    expect(enqueued).toContainEqual({ job: "ticketCreated", data: { ticketId: t.id } });
    expect(await onTicketCreated(t.id)).toMatchObject({ triaged: true, related: true });

    const s = await suggestion(t.id, "TRIAGE");
    const fields = (s!.output as unknown as TriageOutput).fields;
    const catIds = new Set((await db.category.findMany({ select: { id: true } })).map((c) => c.id));
    expect(catIds.has(fields.category!.value)).toBe(true);
    expect(fields.urgency).toMatchObject({ confidence: 0.8 });
    expect(fields.site?.label).toBe("Celina");
    const body = await sent();
    expect(body).toContain('<ticket key=\\"INC-');
    expect(body).not.toContain("Wheat#2026");
    expect(await db.aiCallLog.count({ where: { feature: "TRIAGE", ticketId: t.id } })).toBe(1);
  });

  it("sets the category by itself only when auto-apply is on and confident enough, with a note", async () => {
    await setAi(async (tx) => {
      await writeSetting(tx, systemActor(), "ai.autoApplyCategory", true);
      await writeSetting(tx, systemActor(), "ai.autoApplyThreshold", 0.75);
    });
    const t = await createTicket(requester, {
      type: "INCIDENT",
      title: "Printer jams",
      descriptionHtml: html("Printer jams on labels."),
      urgency: "MEDIUM",
    });
    await onTicketCreated(t.id);
    const after = await db.ticket.findUniqueOrThrow({ where: { id: t.id } });
    expect(after.categoryId).not.toBeNull();
    expect(
      await db.ticketComment.count({ where: { ticketId: t.id, isSystem: true, bodyText: { contains: "AI triage" } } }),
    ).toBe(1);
    expect(await db.auditEvent.count({ where: { entityId: t.id, summary: { contains: "AI triage" } } })).toBe(1);

    await setAi(async (tx) => writeSetting(tx, systemActor(), "ai.autoApplyThreshold", 0.95));
    const t2 = await createTicket(requester, {
      type: "INCIDENT",
      title: "Printer jams again",
      descriptionHtml: html("Same."),
      urgency: "MEDIUM",
    });
    await onTicketCreated(t2.id);
    expect((await db.ticket.findUniqueOrThrow({ where: { id: t2.id } })).categoryId).toBeNull();
  });

  it("flags a similar open ticket from the last 24 hours as a possible duplicate", async () => {
    const first = await createTicket(requester, {
      type: "INCIDENT",
      title: "Outlook keeps asking for my password",
      descriptionHtml: html("Outlook keeps prompting for my password on the office PC."),
      urgency: "MEDIUM",
    });
    await onTicketCreated(first.id);
    const second = await createTicket(requester, {
      type: "INCIDENT",
      title: "Outlook keeps asking for password",
      descriptionHtml: html("Outlook keeps prompting for the password on my office PC."),
      urgency: "MEDIUM",
    });
    await onTicketCreated(second.id);
    const dups = (await suggestion(second.id, "DUPLICATES"))!.output as {
      candidates: Array<{ ticketId: string; sameSite: boolean }>;
    };
    expect(dups.candidates[0]).toMatchObject({ ticketId: first.id, sameSite: true });
  });

  it("finds related pages, and resolved tickets with how they were fixed", async () => {
    const km = testActor(["KNOWLEDGE_MANAGER"]);
    const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "infrastructure" } });
    const book = await createBook(testActor(["AGENT"]), { name: "Printers", shelfIds: [shelf.id] });
    const p = await createPage(testActor(["AGENT"]), { bookId: book.id, title: "Zebra label jams" });
    const content: PMDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "z1" },
          content: [{ type: "text", text: "Zebra printer label jams: open the cover and clear the backing." }],
        },
      ],
    };
    await savePage(km, { pageId: p.id, title: "Zebra label jams", content, editorMode: "WYSIWYG", submit: false });
    await reindexAll();

    const old = await createTicket(requester, {
      type: "INCIDENT",
      title: "Zebra printer label jam",
      descriptionHtml: html("The zebra printer jams on labels."),
      urgency: "MEDIUM",
    });
    await changeStatus(agent, {
      id: old.id,
      status: "RESOLVED",
      resolutionCode: "Fixed",
      resolutionNotes: "Cleared the backing under the cover.",
    });
    expect(enqueued).toContainEqual({ job: "ticketResolved", data: { ticketId: old.id } });
    expect(await onTicketResolved(old.id)).toBe(true);
    expect(await db.ticketKnowledge.findUnique({ where: { ticketId: old.id } })).toMatchObject({
      resolution: "Fixed: Cleared the backing under the cover.",
    });

    const t = await createTicket(requester, {
      type: "INCIDENT",
      title: "Zebra label printer jams",
      descriptionHtml: html("Labels jam in the zebra printer."),
      urgency: "MEDIUM",
    });
    await onTicketCreated(t.id);
    const related = (await db.aiSuggestion.findFirst({ where: { ticketId: t.id, feature: "RECOMMENDATION" } }))!
      .output as {
      pages: Array<{ pageId: string }>;
      tickets: Array<{ ticketId: string }>;
    };
    expect(related.pages.map((x) => x.pageId)).toContain(p.id);
    expect(related.tickets.map((x) => x.ticketId)).toContain(old.id);
  });
});

describe("thread summaries", () => {
  it('summarizes long conversations, leaving out messages marked "don\'t send to AI"', async () => {
    const t = await createTicket(requester, {
      type: "INCIDENT",
      title: "VPN drops",
      descriptionHtml: html("VPN drops hourly."),
      urgency: "MEDIUM",
    });
    expect(await onTicketSummary(t.id)).toBe(false); // too short
    for (let i = 0; i < 6; i++)
      await addComment(requester, { ticketId: t.id, bodyHtml: html(`Still dropping, try ${i}.`) });
    await addComment(agent, {
      ticketId: t.id,
      bodyHtml: html("The PSK is KESTREL-77, retype it."),
      visibility: "INTERNAL",
      doNotSendToAi: true,
    });
    expect(enqueued.filter((e) => e.job === "ticketSummary")).not.toHaveLength(0);
    expect(await onTicketSummary(t.id)).toBe(true);
    expect((await suggestion(t.id, "SUMMARY"))!.output).toMatchObject({ messages: 6 });
    expect(await sent()).not.toContain("KESTREL-77");
  });
});
