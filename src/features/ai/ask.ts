import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { pageUrl } from "@/features/docs/urls";
import type { Actor } from "@/server/actor";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import { logger } from "@/server/logger";
import { chunkBlocks } from "./chunker";
import { ASK_PROMPT, NOT_COVERED } from "./prompts/ask";
import { AiCallError, AiUnavailableError, claudeStream } from "./provider";
import { retrieveChunks, type RetrievedChunk } from "./retrieval";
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

export interface AskCitation {
  n: number;
  pageId: string;
  anchor: string;
  title: string;
  section: string;
  url: string;
  quote: string;
}

/** The events the browser reads (event name: data). */
export type AskEvent =
  | { event: "sources"; data: { sources: Array<{ title: string; section: string; url: string }> } }
  | { event: "text"; data: { index: number; text: string } }
  | { event: "citation"; data: { index: number } & AskCitation }
  | { event: "done"; data: { questionId: string; conversationId: string; covered: boolean } }
  | { event: "error"; data: { message: string; reason: string } };

const urlOf = (c: RetrievedChunk, anchor: string) => pageUrl(c.bookSlug, c.pageSlug, anchor);

/** Maps an API citation to the page paragraph it came from, numbering pages in order of use. */
export function citationMapper(chunks: RetrievedChunk[]) {
  const numbers = new Map<string, number>();
  return (c: Anthropic.Beta.BetaTextCitation): AskCitation | null => {
    if (c.type !== "search_result_location") return null;
    const chunk = chunks[c.search_result_index];
    if (!chunk) return null;
    const blocks = chunkBlocks(chunk.text);
    const anchor =
      blocks.length === chunk.anchors.length ? (chunk.anchors[c.start_block_index] ?? chunk.anchor) : chunk.anchor;
    const key = `${chunk.pageId}#${anchor}`;
    if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
    return {
      n: numbers.get(key)!,
      pageId: chunk.pageId,
      anchor,
      title: chunk.pageTitle,
      section: chunk.headingPath,
      url: urlOf(chunk, anchor),
      quote: c.cited_text.length > 300 ? `${c.cited_text.slice(0, 300)}…` : c.cited_text,
    };
  };
}

/** The chunks as search results: one text block per page block, so citations land on a paragraph. */
export function searchResults(chunks: RetrievedChunk[]): Anthropic.Beta.BetaSearchResultBlockParam[] {
  return chunks.map((c) => ({
    type: "search_result",
    source: `page:${c.pageId}#${c.anchor}`,
    title: c.contextPrefix,
    content: chunkBlocks(c.text).map((text) => ({ type: "text" as const, text })),
    citations: { enabled: true },
  }));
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
        citations: citations.map(({ n, pageId, anchor, quote }) => ({ n, kind: "page", pageId, anchor, quote })),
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

  const toCitation = citationMapper(chunks);
  const citations: AskCitation[] = [];
  try {
    const result = await claudeStream({
      ctx: {
        feature: "ASK",
        userId: actor.userId,
        sourceRefs: { pages: [...new Set(chunks.map((c) => c.pageId))], chunks: chunks.map((c) => c.chunkId) },
      },
      role: "answer",
      prompt: ASK_PROMPT,
      effort: "low",
      maxTokens: 4000,
      signal,
      messages: [
        ...history.flatMap((h) => [
          { role: "user" as const, content: h.question },
          { role: "assistant" as const, content: h.answer || "(no answer)" },
        ]),
        { role: "user", content: [...searchResults(chunks), { type: "text", text: input.question }] },
      ],
      onEvent: (e) => {
        if (e.type === "text") emit({ event: "text", data: { index: e.index, text: e.text } });
        else {
          const c = toCitation(e.citation);
          if (!c) return;
          if (!citations.some((x) => x.n === c.n)) citations.push(c);
          emit({ event: "citation", data: { index: e.index, ...c } });
        }
      },
    });
    const covered = !result.text.trimStart().startsWith(NOT_COVERED) && citations.length > 0;
    await save(result.text, citations, covered, result.logId);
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

/** Server-sent events for `ask`: one "event:/data:" pair per event. */
export function askStream(actor: Actor, input: AskInput, signal?: AbortSignal): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      const emit = (e: AskEvent) => {
        try {
          controller.enqueue(enc.encode(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`));
        } catch {
          // The browser went away; the answer is still saved.
        }
      };
      try {
        await ask(actor, input, emit, signal);
      } catch (err) {
        emit({ event: "error", data: { message: (err as Error).message, reason: "forbidden" } });
      } finally {
        controller.close();
      }
    },
  });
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
