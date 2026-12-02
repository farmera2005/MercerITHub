import { beforeEach, describe, expect, it, vi } from "vitest";
import { personActor, turnAiOn, withAiStandin } from "../../../tests/ai";
import { testActor } from "../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { bootstrap } from "../../../scripts/bootstrap";
import { main as aiEvalCli } from "../../../scripts/ai-eval";
import { DEMO_EVAL_QUESTIONS, DEMO_EVAL_TICKETS } from "../../../scripts/lib/demo-ai";
import { seedDemo } from "../../../scripts/seed";
import type { PMDoc } from "@/features/docs/content/types";
import { setPageMeta } from "@/features/docs/service/metadata";
import { savePage } from "@/features/docs/service/revisions";
import { createBook, createPage } from "@/features/docs/service/structure";
import type { Actor } from "@/server/actor";
import { db } from "@/server/db";
import { BadRequestError, ForbiddenError } from "@/server/errors";
import { reindexAll } from "./indexing";
import {
  createCliRun,
  draftEvalQuestions,
  getEvalRun,
  getEvaluation,
  importEvalTickets,
  runEvaluation,
  saveEvalQuestion,
  setEvalQuestionStatus,
  startEvalRun,
} from "./evaluation";

const enqueued = vi.hoisted(() => [] as Array<{ job: string; data: unknown }>);
vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async (_q: string, job: string, data: unknown) => {
    enqueued.push({ job, data });
    return "job-id";
  },
}));

/** The evaluation (PLAN.md §12.1 J) against the AI stand-in. */
const ai = withAiStandin(4765);
let km: Actor;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  await turnAiOn();
  enqueued.length = 0;
  km = personActor(
    (await db.user.create({ data: { email: "kim@ithub.test", name: "Kim", roles: ["KNOWLEDGE_MANAGER"] } })).id,
    ["KNOWLEDGE_MANAGER"],
  );
  await ai.reset();
});

const doc = (text: string): PMDoc => ({
  type: "doc",
  content: [{ type: "paragraph", attrs: { id: "p1" }, content: [{ type: "text", text }] }],
});

async function book() {
  const shelf = await db.shelf.findUniqueOrThrow({ where: { slug: "infrastructure" } });
  const b = await createBook(testActor(["AGENT"]), { name: "Printers", shelfIds: [shelf.id] });
  const add = async (title: string, text: string) => {
    const p = await createPage(testActor(["AGENT"]), { bookId: b.id, title });
    await savePage(testActor(["KNOWLEDGE_MANAGER"]), {
      pageId: p.id,
      title,
      content: doc(text),
      editorMode: "WYSIWYG",
      submit: false,
    });
    return p;
  };
  const jam = await add("Zebra label jams", "Open the cover of the Zebra printer and pull out the label backing.");
  const secret = await add("Printer admin PINs", "The front-panel admin PIN for the Zebra printers is 4471.");
  await setPageMeta(testActor(["KNOWLEDGE_MANAGER"]), { pageId: secret.id, isSensitive: true });
  return { b, jam, secret };
}

describe("the evaluation set", () => {
  it("is for Knowledge Managers and Admins", async () => {
    await expect(getEvaluation(testActor(["AGENT"]))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await getEvaluation(km)).targets).toEqual({ questions: 50, tickets: 30 });
  });

  it("drafts questions from a book's pages for review, never from Sensitive pages", async () => {
    const { b, jam } = await book();
    const r = await draftEvalQuestions(km, { bookId: b.id, perPage: 2 });
    expect(r).toMatchObject({ pages: 1, failed: [] });
    const drafts = await db.evalQuestion.findMany();
    expect(drafts.length).toBeGreaterThan(0);
    expect(drafts.every((q) => q.status === "DRAFT" && q.source === "AI" && q.expectedPageId === jam.id)).toBe(true);
    const sent = await ai.sent();
    expect(sent).toContain("label backing");
    expect(sent).not.toContain("4471");
    expect(await db.aiCallLog.count({ where: { feature: "EVAL", promptVersion: "evalq-1" } })).toBe(1);

    // A second draft skips pages that already have questions.
    await expect(draftEvalQuestions(km, { bookId: b.id })).rejects.toBeInstanceOf(BadRequestError);

    // The review: keep them.
    await setEvalQuestionStatus(km, { ids: drafts.map((d) => d.id), status: "KEPT" });
    expect(await db.evalQuestion.count({ where: { status: "KEPT", reviewedById: km.userId } })).toBe(drafts.length);
  });

  it("takes questions with the page by address or exact title", async () => {
    const { jam } = await book();
    await saveEvalQuestion(km, {
      question: "Labels stuck in the printer?",
      page: "/books/printers/page/zebra-label-jams",
    });
    await saveEvalQuestion(km, { question: "Label roll jammed", page: "zebra label JAMS" });
    expect(await db.evalQuestion.count({ where: { expectedPageId: jam.id, status: "KEPT" } })).toBe(2);
    await expect(saveEvalQuestion(km, { question: "Something else", page: "No such page" })).rejects.toThrow(
      /No page "No such page"/,
    );
    expect(await db.auditEvent.count({ where: { action: "ai.eval_question.create" } })).toBe(2);
  });

  it("imports past tickets from CSV, reporting the rows it couldn't take", async () => {
    const { jam } = await book();
    const csv = [
      "Title,Description,How it was fixed,Page,Ref",
      '"Labels jam, again","The Zebra printer jams on every label.","Cleared the backing.",Zebra label jams,T-1',
      "Missing fix,Something broke,,,T-2",
      "Monitor flicker,Second screen flickers,Swapped the dock,,T-3",
      "Wrong page,x,y,No such page,T-4",
    ].join("\n");
    const r = await importEvalTickets(km, { csv });
    expect(r.imported).toBe(2);
    expect(r.errors.map((e) => e.line)).toEqual([3, 5]);
    const tickets = await db.evalTicket.findMany({ orderBy: { externalRef: "asc" } });
    expect(tickets.map((t) => [t.externalRef, t.expectedPageId])).toEqual([
      ["T-1", jam.id],
      ["T-3", null],
    ]);
  });
});

describe("runs", () => {
  it("start in the worker, one at a time", async () => {
    await book();
    await reindexAll();
    await saveEvalQuestion(km, { question: "Labels stuck in the printer?", page: "Zebra label jams" });
    const run = await startEvalRun(km);
    expect(enqueued).toContainEqual({ job: "evalRun", data: { runId: run.id } });
    await expect(startEvalRun(km)).rejects.toThrow(/already running/);
    const done = (await runEvaluation(run.id))!;
    expect(done.status).toBe("DONE");
    expect(Number(done.hitAt5)).toBe(1);
    const view = await getEvalRun(km, run.id);
    expect(view.results[0]).toMatchObject({ rank: 1, citedExpected: true });
  });

  it("measure the demo set in CI against the stand-ins (a regression check, not the acceptance number)", async () => {
    await seedDemo();
    await reindexAll();
    expect(await db.evalQuestion.count({ where: { status: "KEPT" } })).toBe(DEMO_EVAL_QUESTIONS.length);
    expect(await db.evalTicket.count()).toBe(DEMO_EVAL_TICKETS.length);
    const { id } = await createCliRun();
    const run = (await runEvaluation(id))!;
    expect(run.status).toBe("DONE");
    // With the stand-in's word-hashing embeddings: a floor that catches a broken pipeline.
    expect(Number(run.hitAt5)).toBeGreaterThanOrEqual(0.8);
    expect(Number(run.citedRight)).toBeGreaterThanOrEqual(0.6);
    expect(Number(run.ticketHitAt5)).toBeGreaterThanOrEqual(0.7);
    // Sensitive demo pages never reach the stand-in.
    const sent = await ai.sent();
    expect(sent).not.toContain("don't copy this page into tickets or email");
    expect(sent).not.toContain("Cyber liability policy");

    // The command line: retrieval only, with a target.
    expect(await aiEvalCli(["--no-ask", "--min-top5", "0.8"])).toBe(0);
    expect(await aiEvalCli(["--no-ask", "--min-top5", "1.01"])).toBe(1);
  }, 120_000);
});
