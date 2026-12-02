import "server-only";
import { z } from "zod";
import { pageUrl } from "@/features/docs/urls";
import type { Actor } from "@/server/actor";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import { logger } from "@/server/logger";
import { ASK_PROMPT, NOT_COVERED } from "./prompts/ask";
import { AiCallError, AiUnavailableError, claudeStream } from "./provider";
import { retrieveChunks, type RetrievedChunk } from "./retrieval";
import { citationMapper, pageSources, searchResults, sseStream, type Citation } from "./sources";
import { featureOn, loadAiSettings } from "./settings";

/**
 * Ask the docs (PLAN.md §12.2), for IT staff (decision 40): the best permitted chunks go to Claude
 * as search results with citations on; the answer streams back as server-sent events, with each
 * citation mapped to its page and paragraph. Not-covered answers feed the Doc gaps report.
 */

export const AskInput = z.object({
  question: z.string().trim().min(2, "Ask a question.").max(2000),
  /** The first question's id, for a follow-up. */
  conversationId: z.uuid().optional(),
});
export type AskInput = z.input<typeof AskInput>;

export const ASK_CHUNKS = 10;
const HISTORY_TURNS = 4;

export type AskCitation = Citation;

/** The events the browser reads (event name: data). */
export type AskEvent =
  | { event: "sources"; data: { sources: Array<{ title: string; section: string; url: string }> } }
  | { event: "text"; data: { index: number; text: string } }
  | { event: "citation"; data: { index: number } & AskCitation }
  | { event: "done"; data: { questionId: string; conversationId: string; covered: boolean } }
  | { event: "error"; data: { message: string; reason: string } };

const urlOf = (c: RetrievedChunk, anchor: string) => pageUrl(c.bookSlug, c.pageSlug, anchor);

/**
 * Claude's answer from retrieved chunks, with citations mapped to page paragraphs. Shared by Ask
 * and the evaluation (which measures whether Ask cites the right page).
 */
export async function answerFromChunks(opts: {
  question: string;
  chunks: RetrievedChunk[];
  history?: Array<{ question: string; answer: string | null }>;
  ctx: { feature: "ASK" | "EVAL"; userId?: string; sourceRefs?: Record<string, unknown> };
  signal?: AbortSignal;
  onText?: (index: number, text: string) => void;
  onCitation?: (index: number, c: AskCitation) => void;
}) {
  const { chunks } = opts;
  const sources = pageSources(chunks);
  const toCitation = citationMapper(sources);
  const citations: AskCitation[] = [];
  const result = await claudeStream({
    ctx: {
      ...opts.ctx,
      sourceRefs: {
        ...opts.ctx.sourceRefs,
        pages: [...new Set(chunks.map((c) => c.pageId))],
        chunks: chunks.map((c) => c.chunkId),
      },
    },
    role: "answer",
    prompt: ASK_PROMPT,
    effort: "low",
    maxTokens: 4000,
    signal: opts.signal,
    messages: [
      ...(opts.history ?? []).flatMap((h) => [
        { role: "user" as const, content: h.question },
        { role: "assistant" as const, content: h.answer || "(no answer)" },
      ]),
      { role: "user", content: [...searchResults(sources), { type: "text", text: opts.question }] },
    ],
    onEvent: (e) => {
      if (e.type === "text") opts.onText?.(e.index, e.text);
      else {
        const c = toCitation(e.citation);
        if (!c) return;
        if (!citations.some((x) => x.n === c.n)) citations.push(c);
        opts.onCitation?.(e.index, c);
      }
    },
  });
  const covered = !result.text.trimStart().startsWith(NOT_COVERED) && citations.length > 0;
  return { text: result.text, citations, covered, logId: result.logId };
}

/**
 * Runs one question and reports progress through `emit`. Throws only before anything was emitted
 * (permission); every later failure becomes an `error` event.
 */
export async function ask(
  actor: Actor,
  raw: AskInput,
  emit: (e: AskEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (actor.kind !== "user" || !can(actor, "ai.ask")) throw new ForbiddenError("Ask the docs is for IT staff.");
  const input = AskInput.parse(raw);
  const s = await loadAiSettings();
  if (!featureOn(s, "ask")) {
    emit({ event: "error", data: { message: "Ask the docs is turned off.", reason: "off" } });
    return;
  }

  const history = input.conversationId
    ? await db.askQuestion.findMany({
        where: { userId: actor.userId, OR: [{ id: input.conversationId }, { conversationId: input.conversationId }] },
        orderBy: { createdAt: "desc" },
        take: HISTORY_TURNS,
        select: { question: true, answer: true },
      })
    : [];
  history.reverse();
  const conversationId = input.conversationId ?? null;

  const query = [history.at(-1)?.question, input.question].filter(Boolean).join("\n");
  const chunks = await retrieveChunks(actor, query, { limit: ASK_CHUNKS, feature: "ASK" });
  emit({
    event: "sources",
    data: {
      sources: [...new Map(chunks.map((c) => [c.pageId, c])).values()].map((c) => ({
        title: c.pageTitle,
        section: c.headingPath,
        url: urlOf(c, c.anchor),
      })),
    },
  });

  const save = async (answer: string | null, citations: AskCitation[], covered: boolean, aiCallId: string | null) => {
    // Questions are a record of activity, like page views: written directly, not audited.
    const row = await db.askQuestion.create({
      data: {
        userId: actor.userId,
        conversationId,
        question: input.question,
        answer,
        citations: citations.map(({ n, kind, pageId, anchor, quote }) => ({ n, kind, pageId, anchor, quote })),
        lowConfidence: !covered,
        aiCallId,
      },
      select: { id: true },
    });
    emit({ event: "done", data: { questionId: row.id, conversationId: conversationId ?? row.id, covered } });
  };

  if (!chunks.length) {
    const text = `${NOT_COVERED}: nothing in the docs you can see matches this question.`;
    emit({ event: "text", data: { index: 0, text } });
    await save(text, [], false, null);
    return;
  }

  try {
    const result = await answerFromChunks({
      question: input.question,
      chunks,
      history,
      ctx: { feature: "ASK", userId: actor.userId },
      signal,
      onText: (index, text) => emit({ event: "text", data: { index, text } }),
      onCitation: (index, c) => emit({ event: "citation", data: { index, ...c } }),
    });
    await save(result.text, result.citations, result.covered, result.logId);
  } catch (err) {
    if (err instanceof AiUnavailableError || err instanceof AiCallError) {
      emit({
        event: "error",
        data: { message: err.message, reason: err instanceof AiUnavailableError ? err.reason : err.code },
      });
      return;
    }
    if (signal?.aborted) return;
    logger.error({ err }, "Ask the docs failed");
    emit({ event: "error", data: { message: "Something went wrong. Try again.", reason: "error" } });
  }
}

/** Server-sent events for `ask`. */
export function askStream(actor: Actor, input: AskInput, signal?: AbortSignal): ReadableStream<Uint8Array> {
  return sseStream<AskEvent>(
    (emit) => ask(actor, input, emit, signal),
    (err) => ({ event: "error", data: { message: (err as Error).message, reason: "forbidden" } }),
  );
}

/** Helpful / not helpful on one of the person's own answers. Not helpful ones join the Doc gaps report. */
export async function rateAnswer(actor: Actor, questionId: string, feedback: "HELPFUL" | "NOT_HELPFUL") {
  if (actor.kind !== "user") throw new ForbiddenError();
  const { count } = await db.askQuestion.updateMany({
    where: { id: questionId, userId: actor.userId },
    data: { feedback },
  });
  if (!count) throw new ForbiddenError();
}
