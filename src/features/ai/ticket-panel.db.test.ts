import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import type { PMDoc } from "@/features/docs/content/types";
import { setPageMeta } from "@/features/docs/service/metadata";
import { savePage } from "@/features/docs/service/revisions";
import { createBook, createPage } from "@/features/docs/service/structure";
import { addComment, changeStatus, createTicket } from "@/features/tickets/service/tickets";
import { principalKeysFor, systemActor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";
import { reindexAll } from "./indexing";
import { acceptTriage, draftStream, getTicketAiPanel, linkRelatedPage, rateSuggestion } from "./ticket-panel";
import { onTicketCreated, onTicketResolved } from "./tickets";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

/** The ticket panel (PLAN.md §12.2) against the AI stand-in. */
const PORT = 4761;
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

const person = (id: string, roles: Actor["roles"]): Actor => ({
  kind: "user",
  userId: id,
  displayName: "x",
  roles: ["REQUESTER", ...roles],
  groupIds: [],
  principalKeys: principalKeysFor(["REQUESTER", ...roles], []),
});

const doc = (id: string, text: string): PMDoc => ({
  type: "doc",
  content: [{ type: "paragraph", attrs: { id }, content: [{ type: "text", text }] }],
});

/** A page about Zebra label jams, a resolved ticket about the same, and a new ticket. */
async function scenario() {
  const km = testActor(["KNOWLEDGE_MANAGER"]);
  const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "infrastructure" } });
  const book = await createBook(testActor(["AGENT"]), { name: "Printers", shelfIds: [shelf.id] });
  const page = await createPage(testActor(["AGENT"]), { bookId: book.id, title: "Zebra label jams" });
  await savePage(km, {
    pageId: page.id,
    title: "Zebra label jams",
    content: doc("z1", "Zebra printer label jams: open the cover and clear the backing paper."),
    editorMode: "WYSIWYG",
    submit: false,
  });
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
  await onTicketResolved(old.id);
  const t = await createTicket(requester, {
    type: "INCIDENT",
    title: "Zebra label printer jams",
    descriptionHtml: html("Labels jam in the zebra printer at the scale house."),
    urgency: "MEDIUM",
  });
  await onTicketCreated(t.id);
  return { page, old, t };
}

/** Runs a draft and collects its events. */
async function runDraft(actor: Actor, ticketId: string, kind: "fix" | "reply", notes?: string) {
  const text = await new Response(draftStream(actor, ticketId, { kind, notes })).text();
  return text
    .split("\n\n")
    .filter(Boolean)
    .map((raw) => ({
      event: /^event: (.+)$/m.exec(raw)![1]!,
      data: JSON.parse(/^data: (.+)$/m.exec(raw)![1]!) as Record<string, unknown>,
    }));
}

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  const sys = systemActor();
  await mutate(sys, async (tx) => {
    await setStoredSecret(tx, sys, "anthropic_api_key", "test-key");
    await setStoredSecret(tx, sys, "voyage_api_key", "test-key");
    await writeSetting(tx, sys, "ai.enabled", true);
  });
  clearSettingsCache();
  const site = await db.site.create({ data: { name: "Celina" } });
  const r = await db.user.create({ data: { email: "riley@ithub.test", name: "Riley", siteId: site.id } });
  const a = await db.user.create({ data: { email: "alex@ithub.test", name: "Alex", roles: ["AGENT"] } });
  requester = person(r.id, []);
  agent = person(a.id, ["AGENT"]);
  await fetch(`${URL_}/_test/reset`, { method: "POST" });
});

describe("the panel", () => {
  it("is for agents only", async () => {
    const t = await createTicket(requester, {
      type: "INCIDENT",
      title: "Monitor flickers",
      descriptionHtml: html("The second monitor flickers."),
      urgency: "LOW",
    });
    await expect(getTicketAiPanel(requester, t.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getTicketAiPanel(testActor(["KNOWLEDGE_MANAGER"]), t.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("shows triage, related pages and resolved tickets; hides pages that became sensitive", async () => {
    const { page, old, t } = await scenario();
    const panel = (await getTicketAiPanel(agent, t.id))!;
    expect(panel.pending).toBe(false);
    expect(panel.triage!.fields.map((f) => f.field)).toContain("category");
    expect(panel.pages.map((p) => p.pageId)).toContain(page.id);
    expect(panel.pages[0]!.url).toMatch(/#z1$/);
    expect(panel.resolved).toContainEqual(
      expect.objectContaining({ ticketId: old.id, resolution: "Fixed: Cleared the backing under the cover." }),
    );

    await setPageMeta(testActor(["KNOWLEDGE_MANAGER"]), { pageId: page.id, isSensitive: true });
    expect((await getTicketAiPanel(agent, t.id))!.pages.map((p) => p.pageId)).not.toContain(page.id);
  });

  it("accepts one suggested field, then the rest, through the normal ticket update", async () => {
    const { t } = await scenario();
    const panel = (await getTicketAiPanel(agent, t.id))!;
    const cat = panel.triage!.fields.find((f) => f.field === "category")!;
    await acceptTriage(agent, { suggestionId: panel.triage!.id, fields: ["category"] });
    expect((await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).categoryId).toBe(cat.value);
    expect((await db.aiSuggestion.findUniqueOrThrow({ where: { id: panel.triage!.id } })).status).toBe(
      "PARTIALLY_ACCEPTED",
    );
    expect(await db.auditEvent.count({ where: { entityId: t.id, actorId: agent.userId } })).toBeGreaterThan(0);

    const after = (await getTicketAiPanel(agent, t.id))!;
    expect(after.triage!.fields.find((f) => f.field === "category")!.applied).toBe(true);
    await acceptTriage(agent, { suggestionId: panel.triage!.id, fields: panel.triage!.fields.map((f) => f.field) });
    expect((await db.aiSuggestion.findUniqueOrThrow({ where: { id: panel.triage!.id } })).status).toBe("ACCEPTED");

    await rateSuggestion(agent, panel.triage!.id, "HELPFUL");
    expect((await getTicketAiPanel(agent, t.id))!.triage!.feedback).toBe("HELPFUL");
  });

  it('"Used this" links the page to the ticket', async () => {
    const { page, t } = await scenario();
    await linkRelatedPage(agent, { ticketId: t.id, pageId: page.id, anchor: "z1" });
    expect(await db.ticketPageLink.count({ where: { ticketId: t.id, pageId: page.id, anchor: "z1" } })).toBe(1);
    const panel = (await getTicketAiPanel(agent, t.id))!;
    expect(panel.pages.find((p) => p.pageId === page.id)!.used).toBe(true);
  });
});

describe("drafts", () => {
  it("drafts a fix citing a page paragraph or a resolved ticket, kept for other agents", async () => {
    const { t } = await scenario();
    const events = await runDraft(agent, t.id, "fix");
    expect(events.at(-1)!.event).toBe("done");
    expect(events.some((e) => e.event === "text")).toBe(true);
    const cites = events.filter((e) => e.event === "citation").map((e) => e.data);
    expect(cites.length).toBeGreaterThan(0);
    expect(cites[0]!.url).toMatch(/#z1$|^\/tickets\/INC-/);
    const body = await sent();
    expect(body).toContain("Resolved ticket INC-");
    expect(await db.aiCallLog.count({ where: { promptVersion: "fix-1", ticketId: t.id, userId: agent.userId } })).toBe(
      1,
    );

    const other = person(
      (await db.user.create({ data: { email: "sam@ithub.test", name: "Sam", roles: ["AGENT"] } })).id,
      ["AGENT"],
    );
    const panel = (await getTicketAiPanel(other, t.id))!;
    expect(panel.fix!.text.length).toBeGreaterThan(0);
    expect(panel.fix!.citations.length).toBeGreaterThan(0);
    expect(panel.fix!.blocks.some((b) => b.cites.length > 0)).toBe(true);

    // Re-run with notes: one fix, the new one.
    await runDraft(agent, t.id, "fix", "Already replaced the label roll.");
    const again = (await getTicketAiPanel(agent, t.id))!;
    expect(again.fix!.notes).toBe("Already replaced the label roll.");
    expect(await sent()).toContain("Already replaced the label roll.");
    expect(
      await db.aiSuggestion.count({
        where: { ticketId: t.id, feature: "RECOMMENDATION", output: { path: ["type"], equals: "fix" } },
      }),
    ).toBe(1);
    // The related-pages suggestion is kept alongside.
    expect(
      await db.aiSuggestion.count({
        where: { ticketId: t.id, feature: "RECOMMENDATION", output: { path: ["type"], equals: "related" } },
      }),
    ).toBe(1);
  });

  it("drafts a reply from the public conversation only", async () => {
    const t = await createTicket(requester, {
      type: "INCIDENT",
      title: "Shared drive missing",
      descriptionHtml: html("The S: drive is gone."),
      urgency: "MEDIUM",
    });
    await addComment(agent, {
      ticketId: t.id,
      bodyHtml: html("Their account is in the OU=Quarantine group."),
      visibility: "INTERNAL",
    });
    await addComment(requester, { ticketId: t.id, bodyHtml: html("Still missing after a restart.") });
    const events = await runDraft(agent, t.id, "reply");
    expect(events.at(-1)!.event).toBe("done");
    const body = await sent();
    expect(body).toContain("Still missing after a restart.");
    expect(body).not.toContain("Quarantine");
    expect(await db.aiCallLog.count({ where: { promptVersion: "reply-1", ticketId: t.id } })).toBe(1);
    expect((await getTicketAiPanel(agent, t.id))!.reply!.text.length).toBeGreaterThan(0);
  });

  it("reports the budget cap as an error event", async () => {
    const t = await createTicket(requester, {
      type: "INCIDENT",
      title: "Monitor flickers",
      descriptionHtml: html("The second monitor flickers."),
      urgency: "LOW",
    });
    // This month's spend is already at the $500 cap.
    await db.aiCallLog.create({
      data: {
        feature: "ASK",
        provider: "ANTHROPIC",
        model: "claude-sonnet-5-5",
        costUsd: 500,
        latencyMs: 1,
        status: "OK",
      },
    });
    const events = await runDraft(agent, t.id, "reply");
    expect(events.at(-1)).toMatchObject({ event: "error", data: { reason: "budget" } });
  });
});
