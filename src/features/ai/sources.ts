import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { pageUrl } from "@/features/docs/urls";
import { AppError, ForbiddenError } from "@/server/errors";
import { logger } from "@/server/logger";
import { chunkBlocks } from "./chunker";
import type { RetrievedChunk } from "./retrieval";

/**
 * What Claude answers from (PLAN.md §12.1 E): doc chunks and resolved tickets, sent as search
 * results with citations on (one text block per paragraph), and the citations mapped back to
 * the page paragraph or the ticket they came from.
 */

export type Source =
  | { kind: "page"; chunk: RetrievedChunk }
  | { kind: "ticket"; ticketId: string; key: string; title: string; summary: string; resolution: string };

export interface Citation {
  n: number;
  kind: "page" | "ticket";
  pageId?: string;
  ticketId?: string;
  anchor?: string;
  title: string;
  section: string;
  url: string;
  quote: string;
}

export const pageSources = (chunks: RetrievedChunk[]): Source[] => chunks.map((chunk) => ({ kind: "page", chunk }));

export function searchResults(sources: Source[]): Anthropic.Beta.BetaSearchResultBlockParam[] {
  return sources.map((s) =>
    s.kind === "page"
      ? {
          type: "search_result",
          source: `page:${s.chunk.pageId}#${s.chunk.anchor}`,
          title: s.chunk.contextPrefix,
          content: chunkBlocks(s.chunk.text).map((text) => ({ type: "text" as const, text })),
          citations: { enabled: true },
        }
      : {
          type: "search_result",
          source: `ticket:${s.key}`,
          title: `Resolved ticket ${s.key}: ${s.title}`,
          content: [
            { type: "text" as const, text: `Problem: ${s.summary}` },
            { type: "text" as const, text: `How it was fixed: ${s.resolution}` },
          ],
          citations: { enabled: true },
        },
  );
}

/** Maps API citations to sources, numbering them in order of first use. */
export function citationMapper(sources: Source[]) {
  const numbers = new Map<string, number>();
  const number = (key: string) => {
    if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
    return numbers.get(key)!;
  };
  const quote = (t: string) => (t.length > 300 ? `${t.slice(0, 300)}…` : t);
  return (c: Anthropic.Beta.BetaTextCitation): Citation | null => {
    if (c.type !== "search_result_location") return null;
    const s = sources[c.search_result_index];
    if (!s) return null;
    if (s.kind === "ticket")
      return {
        n: number(`ticket:${s.ticketId}`),
        kind: "ticket",
        ticketId: s.ticketId,
        title: `${s.key}: ${s.title}`,
        section: "",
        url: `/tickets/${s.key}`,
        quote: quote(c.cited_text),
      };
    const chunk = s.chunk;
    const blocks = chunkBlocks(chunk.text);
    const anchor =
      blocks.length === chunk.anchors.length ? (chunk.anchors[c.start_block_index] ?? chunk.anchor) : chunk.anchor;
    return {
      n: number(`page:${chunk.pageId}#${anchor}`),
      kind: "page",
      pageId: chunk.pageId,
      anchor,
      title: chunk.pageTitle,
      section: chunk.headingPath,
      url: pageUrl(chunk.bookSlug, chunk.pageSlug, anchor),
      quote: quote(c.cited_text),
    };
  };
}

/** The event that ends a stream when something fails. */
export interface StreamError {
  event: "error";
  data: { message: string; reason: string };
}

/** What the person reads when something fails that has no message written for them. */
export const STREAM_FAILED = "Something went wrong. Try again.";

/**
 * The error event for a failure the run didn't report itself. Only an AppError's message is
 * written for people (no permission, no such ticket); anything else, such as a database error, is
 * logged and the person reads STREAM_FAILED, so internal details never reach the page.
 */
export function streamError(err: unknown, what: string): StreamError {
  if (err instanceof AppError)
    return {
      event: "error",
      data: { message: err.message, reason: err instanceof ForbiddenError ? "forbidden" : "error" },
    };
  logger.error({ err }, `${what} failed`);
  return { event: "error", data: { message: STREAM_FAILED, reason: "error" } };
}

/**
 * Server-sent events: one "event:/data:" pair per event, from `run`. If `run` throws, the stream
 * ends with streamError's event; `what` names the stream in the log.
 */
export function sseStream<E extends { event: string; data: unknown }>(
  run: (emit: (e: E) => void) => Promise<void>,
  what: string,
): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      const emit = (e: E | StreamError) => {
        try {
          controller.enqueue(enc.encode(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`));
        } catch {
          // The browser went away; whatever was being made is still saved.
        }
      };
      try {
        await run(emit);
      } catch (err) {
        emit(streamError(err, what));
      } finally {
        controller.close();
      }
    },
  });
}

export const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  "x-accel-buffering": "no",
};
