import "server-only";
import { z } from "zod";
import { pageUrl } from "@/features/docs/urls";
import { systemActor, type Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan, visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import { BadRequestError, ConflictError, NotFoundError } from "@/server/errors";
import { logger } from "@/server/logger";
import { afterCommit, mutate } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { parseCsv } from "@/lib/csv";
import { answerFromChunks, ASK_CHUNKS } from "./ask";
import { ASK_PROMPT } from "./prompts/ask";
import { EVAL_QUESTIONS_PROMPT } from "./prompts/evaluation";
import { AiCallError, AiUnavailableError, claudeStructured, embed } from "./provider";
import { retrieveChunksWith, type RetrievedChunk } from "./retrieval";
import { DraftQuestionsInput, EvalQuestionInput, EvalStatusInput, ImportTicketsInput } from "./schemas";
import { aiActive, loadAiSettings } from "./settings";

/**
 * The evaluation (PLAN.md §12.1 J, decision 39), for Knowledge Managers and Admins: a set of
 * questions (drafted by Claude from chosen pages, reviewed by a person) and past tickets (pasted
 * or uploaded as CSV), each with the page that answers it; a run measures whether search finds
 * that page in the top 1 and top 5, whether Ask cites it, and whether the ticket panel shows it.
 * Runs use IT Hub's full view of the docs (Sensitive pages are never indexed).
 */

export const EVAL_TARGET_QUESTIONS = 50;
export const EVAL_TARGET_TICKETS = 30;
const DRAFT_MAX_PAGES = 20;
const PAGE_TEXT_CHARS = 8000;

const assertEval = (actor: Actor) => assertCan(actor, "ai.evaluation");

const pageSelect = { id: true, title: true, slug: true, book: { select: { slug: true, name: true } } } as const;
type PageRef = { id: string; title: string; slug: string; book: { slug: string; name: string } };
const pageView = (p: PageRef | null) => (p ? { id: p.id, title: p.title, url: pageUrl(p.book.slug, p.slug) } : null);

/** A page named by its IT Hub address (or the part after /books/) or its exact title. */
async function resolvePage(ref: string | null | undefined): Promise<string | null> {
  const r = (ref ?? "").trim();
  if (!r) return null;
  const m = /\/books\/([^/]+)\/page\/([^/#?]+)/.exec(r) ?? /^([^/]+)\/page\/([^/#?]+)$/.exec(r);
  const page = m
    ? await db.page.findFirst({
        where: { slug: decodeURIComponent(m[2]!), book: { slug: decodeURIComponent(m[1]!) }, deletedAt: null },
        select: { id: true },
      })
    : await db.page.findFirst({
        where: { title: { equals: r, mode: "insensitive" }, deletedAt: null },
        select: { id: true },
      });
  if (!page) throw new BadRequestError(`No page "${r}". Use the page's address or its exact title.`);
  return page.id;
}

// ── reading

export async function getEvaluation(actor: Actor) {
  assertEval(actor);
  const s = await loadAiSettings();
  const [questions, tickets, runs, bookIds] = await Promise.all([
    db.evalQuestion.findMany({
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      select: {
        id: true,
        question: true,
        status: true,
        source: true,
        createdAt: true,
        expectedPage: { select: pageSelect },
      },
    }),
    db.evalTicket.findMany({
      where: { status: { not: "REJECTED" } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        description: true,
        resolution: true,
        externalRef: true,
        expectedPage: { select: pageSelect },
      },
    }),
    db.evalRun.findMany({
      orderBy: { startedAt: "desc" },
      take: 10,
      include: { startedBy: { select: { name: true } } },
    }),
    visibleIds(actor, "BOOK"),
  ]);
  const books = await db.book.findMany({
    where: { id: { in: [...bookIds] }, deletedAt: null },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const ratio = (d: unknown) => (d == null ? null : Number(d));
  return {
    aiActive: aiActive(s),
    targets: { questions: EVAL_TARGET_QUESTIONS, tickets: EVAL_TARGET_TICKETS },
    questions: questions.map((q) => ({ ...q, expectedPage: pageView(q.expectedPage) })),
    tickets: tickets.map((t) => ({ ...t, expectedPage: pageView(t.expectedPage) })),
    runs: runs.map((r) => ({
      id: r.id,
      status: r.status,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      by: r.startedBy?.name ?? "Command line",
      questions: r.questions,
      tickets: r.tickets,
      hitAt1: ratio(r.hitAt1),
      hitAt5: ratio(r.hitAt5),
      citedRight: ratio(r.citedRight),
      ticketHitAt5: ratio(r.ticketHitAt5),
      costUsd: Number(r.costUsd),
      models: r.models as Record<string, string>,
      promptVersions: r.promptVersions as Record<string, string>,
      error: r.error,
    })),
    books,
  };
}
export type EvaluationView = Awaited<ReturnType<typeof getEvaluation>>;

export async function getEvalRun(actor: Actor, runId: string) {
  assertEval(actor);
  const run = await db.evalRun.findUnique({ where: { id: runId } });
  if (!run) throw new NotFoundError();
  const results = await db.evalResult.findMany({
    where: { runId },
    orderBy: { createdAt: "asc" },
    include: {
      question: { select: { question: true, expectedPage: { select: pageSelect } } },
      ticket: { select: { title: true, expectedPage: { select: pageSelect } } },
    },
  });
  const ids = [...new Set(results.flatMap((r) => r.retrievedPageIds.slice(0, 5)))];
  const pages = await db.page.findMany({ where: { id: { in: ids } }, select: pageSelect });
  return {
    run,
    results: results.map((r) => ({
      id: r.id,
      kind: r.questionId ? ("question" as const) : ("ticket" as const),
      text: r.question?.question ?? r.ticket?.title ?? "(deleted)",
      expected: pageView(r.question?.expectedPage ?? r.ticket?.expectedPage ?? null),
      rank: r.rank,
      citedExpected: r.citedExpected,
      top: r.retrievedPageIds
        .slice(0, 5)
        .map((id) => pageView(pages.find((p) => p.id === id) ?? null))
        .filter((p) => p !== null),
      detail: r.detail as { error?: string } | null,
    })),
  };
}

// ── questions

export async function saveEvalQuestion(actor: Actor, raw: z.input<typeof EvalQuestionInput>) {
  assertEval(actor);
  const input = EvalQuestionInput.parse(raw);
  const expectedPageId = await resolvePage(input.page);
  return mutate(actor, async (tx) => {
    const before = input.id ? await tx.evalQuestion.findUnique({ where: { id: input.id } }) : null;
    if (input.id && !before) throw new NotFoundError();
    const q = before
      ? await tx.evalQuestion.update({
          where: { id: before.id },
          data: {
            question: input.question,
            expectedPageId,
            status: "KEPT",
            reviewedById: actor.userId,
            reviewedAt: new Date(),
          },
        })
      : await tx.evalQuestion.create({
          data: {
            question: input.question,
            expectedPageId,
            status: "KEPT",
            source: "MANUAL",
            createdById: actor.userId,
            reviewedById: actor.userId,
            reviewedAt: new Date(),
          },
        });
    await audit(tx, {
      action: before ? "ai.eval_question.update" : "ai.eval_question.create",
      entityType: "eval_question",
      entityId: q.id,
      summary: q.question,
      before: before ? { question: before.question, expectedPageId: before.expectedPageId } : undefined,
      after: { question: q.question, expectedPageId },
    });
    return { id: q.id };
  });
}

/** Keep or reject drafted questions (the review). */
export async function setEvalQuestionStatus(actor: Actor, raw: z.input<typeof EvalStatusInput>) {
  assertEval(actor);
  const input = EvalStatusInput.parse(raw);
  return mutate(actor, async (tx) => {
    const { count } = await tx.evalQuestion.updateMany({
      where: { id: { in: input.ids } },
      data: { status: input.status, reviewedById: actor.userId, reviewedAt: new Date() },
    });
    await audit(tx, {
      action: "ai.eval_question.review",
      entityType: "eval_question",
      summary: `${count} question${count === 1 ? "" : "s"} ${input.status.toLowerCase()}`,
      after: { ids: input.ids, status: input.status },
    });
    return { count };
  });
}

export async function deleteEvalQuestion(actor: Actor, id: string) {
  assertEval(actor);
  return mutate(actor, async (tx) => {
    const q = await tx.evalQuestion.findUnique({ where: { id } });
    if (!q) throw new NotFoundError();
    await tx.evalQuestion.delete({ where: { id } });
    await audit(tx, {
      action: "ai.eval_question.delete",
      entityType: "eval_question",
      entityId: id,
      summary: q.question,
    });
  });
}

const draftSchema = z.object({ questions: z.array(z.string().max(250)).max(3) });

/** Claude drafts questions from the book's pages, for review; Sensitive pages are never sent. */
export async function draftEvalQuestions(actor: Actor, raw: z.input<typeof DraftQuestionsInput>) {
  assertEval(actor);
  const input = DraftQuestionsInput.parse(raw);
  const visible = await visibleIds(actor, "PAGE");
  const covered = input.onlyNew
    ? new Set(
        (
          await db.evalQuestion.findMany({
            where: { expectedPageId: { not: null }, status: { not: "REJECTED" } },
            select: { expectedPageId: true },
          })
        ).map((q) => q.expectedPageId!),
      )
    : new Set<string>();
  const pages = (
    await db.page.findMany({
      where: { bookId: input.bookId, deletedAt: null, isSensitive: false, publishedRevisionId: { not: null } },
      orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
      select: { id: true, title: true, publishedRevision: { select: { text: true } } },
    })
  )
    .filter((p) => visible.has(p.id) && !covered.has(p.id) && p.publishedRevision?.text.trim())
    .slice(0, DRAFT_MAX_PAGES);
  if (!pages.length) throw new BadRequestError("No published pages left to draft from in this book.");

  const drafted: Array<{ question: string; pageId: string }> = [];
  const failed: string[] = [];
  for (const p of pages) {
    try {
      const r = await claudeStructured({
        ctx: { feature: "EVAL", userId: actor.userId, pageId: p.id },
        role: "fast",
        prompt: EVAL_QUESTIONS_PROMPT,
        effort: "low",
        maxTokens: 1000,
        schema: draftSchema,
        messages: [
          {
            role: "user",
            content: `Write ${input.perPage} question${input.perPage === 1 ? "" : "s"}.\n\n<page title="${p.title.replace(/"/g, "'")}">\n${p.publishedRevision!.text.slice(0, PAGE_TEXT_CHARS)}\n</page>`,
          },
        ],
      });
      const title = p.title.toLowerCase();
      for (const q of r.output.questions.slice(0, input.perPage)) {
        const text = q.trim();
        // Questions that copy the title would flatter search (PLAN.md §12.5).
        if (text.length < 5 || text.toLowerCase().includes(title)) continue;
        drafted.push({ question: text, pageId: p.id });
      }
    } catch (err) {
      if (err instanceof AiUnavailableError) throw err;
      if (!(err instanceof AiCallError)) throw err;
      failed.push(p.title);
      logger.warn({ pageId: p.id, code: err.code }, "drafting evaluation questions failed for a page");
    }
  }
  if (drafted.length) {
    await mutate(actor, async (tx) => {
      await tx.evalQuestion.createMany({
        data: drafted.map((d) => ({
          question: d.question,
          expectedPageId: d.pageId,
          status: "DRAFT" as const,
          source: "AI" as const,
          createdById: actor.userId,
        })),
      });
      await audit(tx, {
        action: "ai.eval_question.draft",
        entityType: "eval_question",
        summary: `Drafted ${drafted.length} questions from ${pages.length} pages`,
        after: { bookId: input.bookId, pages: pages.length, questions: drafted.length },
      });
    });
  }
  return { drafted: drafted.length, pages: pages.length, failed };
}

// ── tickets

const HEADERS: Record<string, "title" | "description" | "resolution" | "page" | "ref"> = {
  title: "title",
  subject: "title",
  description: "description",
  problem: "description",
  details: "description",
  resolution: "resolution",
  "how it was fixed": "resolution",
  fix: "resolution",
  page: "page",
  "page that covers it": "page",
  kb: "page",
  ref: "ref",
  reference: "ref",
  ticket: "ref",
  "ticket number": "ref",
};

/**
 * Past tickets from CSV or pasted spreadsheet rows: title, description, how it was fixed, the
 * page that covers it (optional), a reference (optional). A header row is used when present.
 */
export async function importEvalTickets(actor: Actor, raw: z.input<typeof ImportTicketsInput>) {
  assertEval(actor);
  const { csv } = ImportTicketsInput.parse(raw);
  const rows = parseCsv(csv);
  if (!rows.length) throw new BadRequestError("There are no rows to import.");
  const head = rows[0]!.map((h) => HEADERS[h.trim().toLowerCase()]);
  const hasHeader = head.filter(Boolean).length >= 2;
  const cols = hasHeader ? head : (["title", "description", "resolution", "page", "ref"] as const);
  const at = (row: string[], k: string) => {
    const i = cols.indexOf(k as never);
    return i >= 0 ? (row[i] ?? "").trim() : "";
  };
  const errors: Array<{ line: number; message: string }> = [];
  const ok: Array<{
    title: string;
    description: string;
    resolution: string;
    expectedPageId: string | null;
    externalRef: string | null;
  }> = [];
  for (const [i, row] of rows.entries()) {
    if (hasHeader && i === 0) continue;
    const line = i + 1;
    const title = at(row, "title");
    const description = at(row, "description");
    const resolution = at(row, "resolution");
    if (!title || !description || !resolution) {
      errors.push({ line, message: "Needs a title, a description and how it was fixed." });
      continue;
    }
    try {
      ok.push({
        title: title.slice(0, 300),
        description: description.slice(0, 10_000),
        resolution: resolution.slice(0, 10_000),
        expectedPageId: await resolvePage(at(row, "page")),
        externalRef: at(row, "ref").slice(0, 100) || null,
      });
    } catch (err) {
      errors.push({ line, message: (err as Error).message });
    }
  }
  if (ok.length) {
    await mutate(actor, async (tx) => {
      await tx.evalTicket.createMany({
        data: ok.map((t) => ({ ...t, status: "KEPT" as const, source: "IMPORT" as const, createdById: actor.userId })),
      });
      await audit(tx, {
        action: "ai.eval_ticket.import",
        entityType: "eval_ticket",
        summary: `Imported ${ok.length} evaluation tickets`,
        after: { imported: ok.length, errors: errors.length },
      });
    });
  }
  return { imported: ok.length, errors };
}

export async function deleteEvalTicket(actor: Actor, id: string) {
  assertEval(actor);
  return mutate(actor, async (tx) => {
    const t = await tx.evalTicket.findUnique({ where: { id } });
    if (!t) throw new NotFoundError();
    await tx.evalTicket.delete({ where: { id } });
    await audit(tx, { action: "ai.eval_ticket.delete", entityType: "eval_ticket", entityId: id, summary: t.title });
  });
}

// ── runs

async function newRun(startedById: string | null) {
  const s = await loadAiSettings();
  if (!aiActive(s)) throw new BadRequestError("Turn AI on (Admin → AI) before running the evaluation.");
  const [questions, tickets] = await Promise.all([
    db.evalQuestion.count({ where: { status: "KEPT", expectedPageId: { not: null } } }),
    db.evalTicket.count({ where: { status: "KEPT" } }),
  ]);
  if (!questions && !tickets) throw new BadRequestError("Keep some questions or add tickets first.");
  return {
    status: "RUNNING" as const,
    startedById,
    models: s.models,
    promptVersions: { ask: ASK_PROMPT.version, questions: EVAL_QUESTIONS_PROMPT.version },
    questions,
    tickets,
  };
}

/** Starts a run in the background (the worker); one at a time. */
export async function startEvalRun(actor: Actor) {
  assertEval(actor);
  const running = await db.evalRun.findFirst({
    where: { status: "RUNNING", startedAt: { gt: new Date(Date.now() - 3600_000) } },
  });
  if (running) throw new ConflictError("An evaluation is already running.");
  const data = await newRun(actor.userId);
  return mutate(actor, async (tx) => {
    const run = await tx.evalRun.create({ data, select: { id: true } });
    await audit(tx, {
      action: "ai.eval_run.start",
      entityType: "eval_run",
      entityId: run.id,
      summary: `Evaluation: ${data.questions} questions, ${data.tickets} tickets`,
    });
    afterCommit(() => enqueue("ai", "evalRun", { runId: run.id }));
    return run;
  });
}

/** For `pnpm ai:eval`: a run started from the command line, run here and now. */
export async function createCliRun() {
  return db.evalRun.create({ data: await newRun(null), select: { id: true } });
}

const rankOf = (chunks: RetrievedChunk[], pageId: string | null) => {
  if (!pageId) return { rank: null, pages: [...new Set(chunks.map((c) => c.pageId))] };
  const pages = [...new Set(chunks.map((c) => c.pageId))];
  const i = pages.indexOf(pageId);
  return { rank: i >= 0 ? i + 1 : null, pages };
};

/**
 * Runs the evaluation. Results are a record of the run (like the AI call log), written directly.
 * `ask: false` skips Ask's answers (no Claude spend; retrieval only).
 */
export async function runEvaluation(runId: string, opts: { ask?: boolean } = {}) {
  const run = await db.evalRun.findUnique({ where: { id: runId } });
  if (!run || run.status !== "RUNNING") return null;
  const actor = systemActor();
  const refs = { evalRun: runId };
  try {
    const questions = await db.evalQuestion.findMany({
      where: { status: "KEPT", expectedPageId: { not: null } },
      orderBy: { createdAt: "asc" },
    });
    const tickets = await db.evalTicket.findMany({ where: { status: "KEPT" }, orderBy: { createdAt: "asc" } });
    let top1 = 0;
    let top5 = 0;
    let asked = 0;
    let cited = 0;
    for (const q of questions) {
      const e = await embed({ feature: "EVAL", sourceRefs: refs }, [q.question], "query");
      const chunks = await retrieveChunksWith(
        actor,
        q.question,
        { vector: e.vectors[0]!, model: e.model },
        { limit: ASK_CHUNKS },
      );
      const { rank, pages } = rankOf(chunks, q.expectedPageId);
      if (rank === 1) top1++;
      if (rank !== null && rank <= 5) top5++;
      let citedExpected: boolean | null = null;
      let error: string | undefined;
      if (opts.ask !== false && chunks.length) {
        try {
          const a = await answerFromChunks({
            question: q.question,
            chunks,
            ctx: { feature: "EVAL", sourceRefs: refs },
          });
          citedExpected = a.citations.some((c) => c.pageId === q.expectedPageId);
          asked++;
          if (citedExpected) cited++;
        } catch (err) {
          if (!(err instanceof AiUnavailableError || err instanceof AiCallError)) throw err;
          error = err.message;
        }
      }
      await db.evalResult.create({
        data: {
          runId,
          questionId: q.id,
          rank,
          retrievedPageIds: pages,
          citedExpected,
          detail: error ? { error } : undefined,
        },
      });
    }

    let ticketsWithPage = 0;
    let ticketTop5 = 0;
    for (const t of tickets) {
      const text = `${t.title}\n\n${t.description}`;
      const q = await embed({ feature: "EVAL", sourceRefs: refs }, [text], "query");
      const chunks = await retrieveChunksWith(actor, text, { vector: q.vectors[0]!, model: q.model }, { limit: 10 });
      const { rank, pages } = rankOf(chunks, t.expectedPageId);
      if (t.expectedPageId) {
        ticketsWithPage++;
        if (rank !== null && rank <= 5) ticketTop5++;
      }
      await db.evalResult.create({ data: { runId, ticketId: t.id, rank, retrievedPageIds: pages } });
    }

    const cost = await db.$queryRaw<Array<{ cost: unknown }>>`
      SELECT coalesce(sum(cost_usd), 0) AS cost FROM ai_call_logs
      WHERE created_at >= ${run.startedAt} AND source_refs->>'evalRun' = ${runId}`;
    const share = (n: number, d: number) => (d ? n / d : null);
    return await db.evalRun.update({
      where: { id: runId },
      data: {
        status: "DONE",
        questions: questions.length,
        tickets: tickets.length,
        hitAt1: share(top1, questions.length),
        hitAt5: share(top5, questions.length),
        citedRight: share(cited, asked),
        ticketHitAt5: share(ticketTop5, ticketsWithPage),
        costUsd: Number(cost[0]?.cost ?? 0),
        finishedAt: new Date(),
      },
    });
  } catch (err) {
    logger.error({ err, runId }, "evaluation run failed");
    await db.evalRun.update({
      where: { id: runId },
      data: { status: "FAILED", error: (err as Error).message.slice(0, 500), finishedAt: new Date() },
    });
    return null;
  }
}

/** The questions and tickets of a run whose page wasn't in the top 5 (for the command line). */
export async function getEvalRunSummary(runId: string) {
  const results = await db.evalResult.findMany({
    where: { runId, OR: [{ rank: null }, { rank: { gt: 5 } }] },
    include: {
      question: { select: { question: true, expectedPageId: true } },
      ticket: { select: { title: true, expectedPageId: true } },
    },
  });
  return {
    missed: results
      .filter((r) => (r.question?.expectedPageId ?? r.ticket?.expectedPageId) != null)
      .map((r) => r.question?.question ?? `Ticket: ${r.ticket?.title}`),
  };
}
