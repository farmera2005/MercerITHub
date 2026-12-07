import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import { setOverrides } from "@/features/docs/permissions";
import type { PMDoc } from "@/features/docs/content/types";
import { savePage } from "@/features/docs/service/revisions";
import { createBook, createPage } from "@/features/docs/service/structure";
import { principalKeysFor, systemActor, type Actor } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { setStoredSecret } from "@/server/stored-secrets";
import { ask, rateAnswer, type AskEvent } from "./ask";
import { docGaps } from "./doc-gaps";
import { reindexAll } from "./indexing";

vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async () => "job-id",
}));

/** Ask the docs (PLAN.md §12.2, §12.4 criterion 1) against the AI stand-in. */
const PORT = 4750;
const URL_ = `http://localhost:${PORT}`;
let proc: ChildProcess;

const km = testActor(["KNOWLEDGE_MANAGER"]);
const editor = testActor(["AGENT"]);
let agent: Actor;
let other: Actor;

const doc = (blocks: Array<[string, string, "h" | "p"]>): PMDoc => ({
  type: "doc",
  content: blocks.map(([id, text, kind]) =>
    kind === "h"
      ? { type: "heading", attrs: { level: 2, id }, content: [{ type: "text", text }] }
      : { type: "paragraph", attrs: { id }, content: [{ type: "text", text }] },
  ),
});
async function publish(bookId: string, title: string, content: PMDoc) {
  const p = await createPage(editor, { bookId, title });
  await savePage(km, { pageId: p.id, title, content, editorMode: "WYSIWYG", submit: false });
  return p;
}
async function run(actor: Actor, question: string, conversationId?: string) {
  const events: AskEvent[] = [];
  await ask(actor, { question, conversationId }, (e) => events.push(e));
  const of = <E extends AskEvent["event"]>(name: E) =>
    events.filter((e): e is Extract<AskEvent, { event: E }> => e.event === name);
  return {
    events,
    of,
    text: of("text")
      .map((e) => e.data.text)
      .join(""),
  };
}
const sent = async () =>
  (await (await fetch(`${URL_}/_test/requests`)).json()) as Array<{ path: string; body: unknown }>;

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

let scale: { id: string };
let firewall: { id: string };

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
  const people = await Promise.all(
    ["alex@ithub.test", "sam@ithub.test"].map((email) =>
      db.user.create({ data: { email, name: email.split("@")[0]!, roles: ["AGENT"] } }),
    ),
  );
  const mk = (id: string): Actor => ({
    kind: "user",
    userId: id,
    displayName: "agent",
    roles: ["REQUESTER", "AGENT"],
    groupIds: [],
    principalKeys: principalKeysFor(["REQUESTER", "AGENT"], []),
  });
  agent = mk(people[0]!.id);
  other = mk(people[1]!.id);
  const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "infrastructure" } });
  const book = await createBook(editor, { name: "Scale house", shelfIds: [shelf.id] });
  scale = await publish(
    book.id,
    "Restart the scale indicator",
    doc([
      ["h1", "Steps", "h"],
      ["p1", "Hold the zero key for five seconds to restart the scale indicator.", "p"],
    ]),
  );
  firewall = await publish(
    book.id,
    "Firewall admin",
    doc([["f1", "FortiGate admin access goes through the jump host JH-07.", "p"]]),
  );
  await setOverrides(km, {
    entity: { type: "PAGE", id: firewall.id },
    grants: [
      { principalType: "ROLE", role: "KNOWLEDGE_MANAGER", view: true, create: true, update: true, delete: true },
    ],
  });
  await reindexAll();
  await fetch(`${URL_}/_test/reset`, { method: "POST" });
});

describe("Ask the docs", () => {
  it("streams an answer that cites the page paragraph, and saves it", async () => {
    const r = await run(agent, "How do I restart the scale indicator?");
    expect(r.of("sources")[0]!.data.sources[0]).toMatchObject({ title: "Restart the scale indicator" });
    const [cite] = r.of("citation");
    expect(cite!.data).toMatchObject({ n: 1, pageId: scale.id, title: "Restart the scale indicator" });
    expect(cite!.data.url).toMatch(/\/books\/scale-house\/page\/restart-the-scale-indicator#p1$/); // the paragraph
    expect(r.text).toContain("Hold the zero key");
    const [done] = r.of("done");
    expect(done!.data.covered).toBe(true);

    const saved = await db.askQuestion.findUniqueOrThrow({ where: { id: done!.data.questionId } });
    expect(saved).toMatchObject({
      userId: agent.userId,
      lowConfidence: false,
      citations: [expect.objectContaining({ pageId: scale.id })],
    });
    const call = await db.aiCallLog.findUniqueOrThrow({ where: { id: saved.aiCallId! } });
    expect(call).toMatchObject({ feature: "ASK", model: "claude-sonnet-5-5", userId: agent.userId });
    expect((call.sourceRefs as { pages: string[] }).pages).toContain(scale.id);
  });

  it("never sends a page the person can't see; someone who can see it gets it cited", async () => {
    await run(agent, "How do I get FortiGate admin access through the jump host?");
    const messages = (await sent()).filter((x) => x.path === "/v1/messages");
    expect(JSON.stringify(messages)).not.toContain("JH-07");

    const kmUser = await db.user.create({
      data: { email: "kim@ithub.test", name: "Kim", roles: ["KNOWLEDGE_MANAGER"] },
    });
    const kmActor: Actor = { ...km, userId: kmUser.id };
    const r = await run(kmActor, "How do I get FortiGate admin access through the jump host?");
    expect(r.of("citation").map((c) => c.data.pageId)).toContain(firewall.id);
  });

  it("says when the docs don't cover it, and the question shows in Doc gaps", async () => {
    const r = await run(agent, "What is the holiday schedule for the cafeteria?");
    expect(r.text).toMatch(/^NOT COVERED/);
    expect(r.of("done")[0]!.data.covered).toBe(false);
    const gaps = await docGaps(km);
    expect(gaps[0]).toMatchObject({ title: "What is the holiday schedule for the cafeteria?", notCovered: 1 });
  });

  it("keeps the conversation for a follow-up", async () => {
    const first = await run(agent, "How do I restart the scale indicator?");
    const conversationId = first.of("done")[0]!.data.conversationId;
    await run(agent, "and how long do I hold the key?", conversationId);
    const last = (await sent()).filter((x) => x.path === "/v1/messages").at(-1)!.body as {
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(last.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(last.messages[0]!.content).toBe("How do I restart the scale indicator?");
    expect(await db.askQuestion.count({ where: { conversationId } })).toBe(1);
  });

  it("is for IT staff only, respects the switch and the budget, and feedback is your own", async () => {
    await expect(run(testActor([]), "anything")).rejects.toThrow(/IT staff/);

    await db.aiCallLog.create({
      data: {
        feature: "ASK",
        provider: "ANTHROPIC",
        model: "claude-sonnet-5-5",
        costUsd: 999,
        latencyMs: 1,
        status: "OK",
      },
    });
    const blocked = await run(agent, "How do I restart the scale indicator?");
    expect(blocked.of("error")[0]!.data).toMatchObject({ reason: "budget" });

    await mutate(systemActor(), async (tx) => {
      await writeSetting(tx, systemActor(), "ai.features", {
        ask: false,
        triage: true,
        duplicates: true,
        summaries: true,
        ticketPanel: true,
        kbDrafts: true,
        digest: true,
        teamsIntake: true,
      });
    });
    clearSettingsCache();
    expect((await run(agent, "x y z")).of("error")[0]!.data).toMatchObject({ reason: "off" });

    const q = await db.askQuestion.create({ data: { userId: agent.userId, question: "q", lowConfidence: false } });
    await expect(rateAnswer(other, q.id, "NOT_HELPFUL")).rejects.toThrow();
    await rateAnswer(agent, q.id, "NOT_HELPFUL");
    expect((await db.askQuestion.findUniqueOrThrow({ where: { id: q.id } })).feedback).toBe("NOT_HELPFUL");
  });
});
