import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import type { AiFeature } from "@/generated/prisma/enums";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { budgetStatus, type BudgetStatus } from "./budget";
import { ALERT_AT, maybeAlertBudget } from "./budget-alert";
import { costOf, type Usage } from "./cost";
import { maskSecrets } from "./mask";
import { aiActive, loadAiSettings, type AiSettings } from "./settings";

/**
 * The only code that calls Anthropic or Voyage AI (PLAN.md §12.2). Every call: AI must be on;
 * Claude calls stop when the month's budget is spent (embeddings don't, decision 38); every piece
 * of text is masked (decision 37); every call is logged with its tokens, cost and the IDs of what
 * was sent, never the text. The base URLs are IT Hub's own settings (AI_ANTHROPIC_URL,
 * AI_VOYAGE_URL), never the SDK's ANTHROPIC_BASE_URL.
 */

export type AiUnavailableReason = "off" | "no_key" | "budget";

export class AiUnavailableError extends Error {
  constructor(readonly reason: AiUnavailableReason) {
    super(
      reason === "budget"
        ? "This month's AI budget is spent. An Admin can raise it in Admin → AI."
        : reason === "no_key"
          ? "The AI keys aren't set up."
          : "AI is turned off.",
    );
  }
}

/** The provider failed (or refused); the call was logged. */
export class AiCallError extends Error {
  constructor(
    message: string,
    readonly code: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** What a log row ties a call to (decision 37: IDs of what was sent, never the text). */
export interface AiContext {
  feature: AiFeature;
  userId?: string | null;
  ticketId?: string | null;
  pageId?: string | null;
  sourceRefs?: unknown;
}

/** A versioned system prompt (src/features/ai/prompts). Changing the text means a new version. */
export interface Prompt {
  id: string;
  version: string;
  system: string;
}

export type ModelRole = "answer" | "fast";
export type Effort = "low" | "medium" | "high";

/** Models whose requests get the API's server-side refusal fallback (one retry on another model). */
const FALLBACK_MODELS = /^claude-(sonnet-5-5|opus-5-5|opus-5|fable-5-1|fable-5-2)$/;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

let clientFor: { key: string; url: string; client: Anthropic } | null = null;
function anthropic(s: AiSettings): Anthropic {
  const url = config().AI_ANTHROPIC_URL;
  const key = s.anthropicKey!;
  if (!clientFor || clientFor.key !== key || clientFor.url !== url)
    clientFor = { key, url, client: new Anthropic({ apiKey: key, baseURL: url, maxRetries: 2, timeout: 120_000 }) };
  return clientFor.client;
}

async function ready(): Promise<AiSettings> {
  const s = await loadAiSettings();
  if (!s.enabled) throw new AiUnavailableError("off");
  if (!aiActive(s)) throw new AiUnavailableError("no_key");
  return s;
}

/** The check in Admin → AI runs before AI is on: same calls, without the master switch. */
async function readyForCheck(): Promise<AiSettings> {
  const s = await loadAiSettings();
  if (!s.anthropicKey || !s.voyageKey) throw new AiUnavailableError("no_key");
  return s;
}

// ── logging

interface LogRow {
  ctx: AiContext;
  provider: "ANTHROPIC" | "VOYAGE";
  model: string;
  promptVersion?: string;
  maskedCount: number;
  usage: Usage;
  costUsd: number;
  latencyMs: number;
  status: "OK" | "ERROR" | "REFUSAL" | "BUDGET_BLOCKED";
  stopReason?: string | null;
  errorCode?: string | null;
  requestId?: string | null;
}

/**
 * The call log is itself the record of what happened (like page views), so it's written directly,
 * without an audit event. Its own failure never fails the feature.
 */
async function logCall(r: LogRow): Promise<string | null> {
  try {
    const row = await db.aiCallLog.create({
      data: {
        feature: r.ctx.feature,
        provider: r.provider,
        model: r.model,
        promptVersion: r.promptVersion ?? null,
        userId: r.ctx.userId ?? null,
        ticketId: r.ctx.ticketId ?? null,
        pageId: r.ctx.pageId ?? null,
        sourceRefs: (r.ctx.sourceRefs ?? undefined) as object | undefined,
        maskedCount: r.maskedCount,
        inputTokens: r.usage.inputTokens,
        outputTokens: r.usage.outputTokens,
        cacheReadTokens: r.usage.cacheReadTokens ?? 0,
        cacheWriteTokens: r.usage.cacheWriteTokens ?? 0,
        costUsd: r.costUsd,
        latencyMs: r.latencyMs,
        status: r.status,
        stopReason: r.stopReason ?? null,
        errorCode: r.errorCode ?? null,
        requestId: r.requestId ?? null,
      },
      select: { id: true },
    });
    return row.id;
  } catch (err) {
    logger.error({ err, feature: r.ctx.feature }, "couldn't write the AI call log");
    return null;
  }
}

// ── masking the request

type MessageParam = Anthropic.Beta.BetaMessageParam;

/** Masks every piece of text in the messages: plain text, text blocks, and search results. */
export function maskMessages(messages: MessageParam[]): { messages: MessageParam[]; count: number } {
  let count = 0;
  const mask = (t: string) => {
    const m = maskSecrets(t);
    count += m.count;
    return m.text;
  };
  const block = (b: Anthropic.Beta.BetaContentBlockParam): Anthropic.Beta.BetaContentBlockParam => {
    if (b.type === "text") return { ...b, text: mask(b.text) };
    if (b.type === "search_result")
      return { ...b, title: mask(b.title), content: b.content.map((c) => ({ ...c, text: mask(c.text) })) };
    return b;
  };
  const out = messages.map((m): MessageParam => {
    if (m.content === undefined) return m;
    return {
      ...m,
      content: typeof m.content === "string" ? mask(m.content) : m.content.map(block),
    } as MessageParam;
  });
  return { messages: out, count };
}

// ── Claude

export interface ClaudeRequest {
  ctx: AiContext;
  role: ModelRole;
  prompt: Prompt;
  messages: MessageParam[];
  maxTokens?: number;
  effort?: Effort;
  /** Admin → AI's check runs before AI is turned on. */
  forCheck?: boolean;
}

export interface ClaudeResult {
  message: Anthropic.Beta.BetaMessage;
  text: string;
  model: string;
  logId: string | null;
}

function usageOf(m: Anthropic.Beta.BetaMessage): Usage {
  return {
    inputTokens: m.usage.input_tokens ?? 0,
    outputTokens: m.usage.output_tokens ?? 0,
    cacheReadTokens: m.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: m.usage.cache_creation_input_tokens ?? 0,
  };
}

const textOf = (m: Anthropic.Beta.BetaMessage) =>
  m.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");

async function prepare(req: ClaudeRequest) {
  const s = req.forCheck ? await readyForCheck() : await ready();
  const model = s.models[req.role];
  const masked = maskMessages(req.messages);
  const budget = req.forCheck ? null : await budgetStatus(s);
  if (budget?.blocked) {
    await logCall({
      ctx: req.ctx,
      provider: "ANTHROPIC",
      model,
      promptVersion: req.prompt.version,
      maskedCount: masked.count,
      usage: { inputTokens: 0, outputTokens: 0 },
      costUsd: 0,
      latencyMs: 0,
      status: "BUDGET_BLOCKED",
    });
    await alertBudget(s);
    throw new AiUnavailableError("budget");
  }
  const fallback = FALLBACK_MODELS.test(model);
  const params = {
    model,
    max_tokens: req.maxTokens ?? 8000,
    // The system prompt is stable per version: cached, so repeated calls pay less for it.
    system: [{ type: "text" as const, text: req.prompt.system, cache_control: { type: "ephemeral" as const } }],
    messages: masked.messages,
    output_config: { effort: req.effort ?? "low" },
    ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
  };
  return { s, model, params, maskedCount: masked.count, budget };
}

/** The 80% / 100% alert to Admins; never fails the call it follows. */
async function alertBudget(s: AiSettings) {
  try {
    await maybeAlertBudget(s);
  } catch (err) {
    logger.error({ err }, "AI budget alert failed");
  }
}

async function finish(
  req: ClaudeRequest,
  s: AiSettings,
  requested: string,
  maskedCount: number,
  started: number,
  message: Anthropic.Beta.BetaMessage,
  requestId: string | null | undefined,
  budget: BudgetStatus | null,
): Promise<ClaudeResult> {
  const usage = usageOf(message);
  const served = message.model || requested;
  const refused = message.stop_reason === "refusal";
  const costUsd = costOf(s.prices, served, usage);
  const logId = await logCall({
    ctx: req.ctx,
    provider: "ANTHROPIC",
    model: served,
    promptVersion: req.prompt.version,
    maskedCount,
    usage,
    costUsd,
    latencyMs: Date.now() - started,
    status: refused ? "REFUSAL" : "OK",
    stopReason: message.stop_reason,
    requestId,
  });
  // Only when this call may have crossed 80%: no extra queries otherwise.
  if (budget && (budget.spentUsd + costUsd) / budget.capUsd >= ALERT_AT) await alertBudget(s);
  if (refused) throw new AiCallError("Claude declined this request.", "refusal");
  return { message, text: textOf(message), model: served, logId };
}

async function failed(
  req: ClaudeRequest,
  model: string,
  maskedCount: number,
  started: number,
  err: unknown,
): Promise<never> {
  const code =
    err instanceof Anthropic.APIError
      ? String(err.status ?? "api_error")
      : err instanceof Error && err.name === "AbortError"
        ? "aborted"
        : "error";
  await logCall({
    ctx: req.ctx,
    provider: "ANTHROPIC",
    model,
    promptVersion: req.prompt.version,
    maskedCount,
    usage: { inputTokens: 0, outputTokens: 0 },
    costUsd: 0,
    latencyMs: Date.now() - started,
    status: "ERROR",
    errorCode: code,
    requestId: err instanceof Anthropic.APIError ? err.requestID : null,
  });
  logger.warn({ feature: req.ctx.feature, model, code }, "AI call failed");
  throw new AiCallError(
    err instanceof Anthropic.AuthenticationError
      ? "The Anthropic API key was refused."
      : err instanceof Anthropic.RateLimitError
        ? "Claude is busy (rate limited). Try again in a minute."
        : "Claude couldn't be reached. Try again.",
    code,
    { cause: err },
  );
}

/** One Claude call, whole answer. */
export async function claudeText(req: ClaudeRequest): Promise<ClaudeResult> {
  const { s, model, params, maskedCount, budget } = await prepare(req);
  const started = Date.now();
  try {
    const res = await anthropic(s).beta.messages.create(params).withResponse();
    return await finish(req, s, model, maskedCount, started, res.data, res.request_id, budget);
  } catch (err) {
    if (err instanceof AiCallError) throw err;
    return failed(req, model, maskedCount, started, err);
  }
}

/** One Claude call whose answer must match `schema` (structured output). */
export async function claudeStructured<T extends z.ZodType>(
  req: ClaudeRequest & { schema: T },
): Promise<ClaudeResult & { output: z.infer<T> }> {
  const { s, model, params, maskedCount, budget } = await prepare(req);
  const started = Date.now();
  try {
    // parse() returns a plain promise (no withResponse()); the request id is on the message.
    const parsed = await anthropic(s).beta.messages.parse({
      ...params,
      output_config: { ...params.output_config, format: betaZodOutputFormat(req.schema) },
    });
    const requestId = (parsed as { _request_id?: string | null })._request_id;
    const result = await finish(req, s, model, maskedCount, started, parsed, requestId, budget);
    const output = parsed.parsed_output;
    if (output == null) throw new AiCallError("Claude's answer didn't match the expected form.", "unparseable");
    return { ...result, output: output as z.infer<T> };
  } catch (err) {
    if (err instanceof AiCallError) throw err;
    return failed(req, model, maskedCount, started, err);
  }
}

/** What the streaming call reports as the answer arrives. `index` is the content block. */
export type StreamEvent =
  | { type: "text"; index: number; text: string }
  | { type: "citation"; index: number; citation: Anthropic.Beta.BetaTextCitation };

/** One Claude call, streamed: `onEvent` gets text and citations as they arrive. */
export async function claudeStream(
  req: ClaudeRequest & { onEvent: (e: StreamEvent) => void; signal?: AbortSignal },
): Promise<ClaudeResult> {
  const { s, model, params, maskedCount, budget } = await prepare(req);
  const started = Date.now();
  try {
    const stream = anthropic(s).beta.messages.stream(params, { signal: req.signal });
    for await (const ev of stream) {
      if (ev.type !== "content_block_delta") continue;
      if (ev.delta.type === "text_delta") req.onEvent({ type: "text", index: ev.index, text: ev.delta.text });
      else if (ev.delta.type === "citations_delta")
        req.onEvent({ type: "citation", index: ev.index, citation: ev.delta.citation });
    }
    const message = await stream.finalMessage();
    return await finish(req, s, model, maskedCount, started, message, stream.request_id, budget);
  } catch (err) {
    if (err instanceof AiCallError) throw err;
    return failed(req, model, maskedCount, started, err);
  }
}

// ── Voyage AI embeddings

export type EmbedInput = "document" | "query";
export const EMBEDDING_DIMENSIONS = 1024;
const EMBED_BATCH = 64;

/**
 * Embeddings for `texts` (masked first), in order. Not stopped by the budget (they cost cents;
 * decision 38). Documented REST API: POST /v1/embeddings.
 */
export async function embed(
  ctx: AiContext,
  texts: string[],
  inputType: EmbedInput,
  opts: { forCheck?: boolean } = {},
): Promise<{ vectors: number[][]; model: string }> {
  const s = opts.forCheck ? await readyForCheck() : await ready();
  const model = s.models.embedding;
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH).map((t) => maskSecrets(t));
    const maskedCount = batch.reduce((n, m) => n + m.count, 0);
    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(new URL("/v1/embeddings", config().AI_VOYAGE_URL), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${s.voyageKey}` },
        body: JSON.stringify({
          input: batch.map((m) => m.text),
          model,
          input_type: inputType,
          output_dimension: EMBEDDING_DIMENSIONS,
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      await logCall({
        ctx,
        provider: "VOYAGE",
        model,
        maskedCount,
        usage: { inputTokens: 0, outputTokens: 0 },
        costUsd: 0,
        latencyMs: Date.now() - started,
        status: "ERROR",
        errorCode: "unreachable",
      });
      logger.warn({ err, feature: ctx.feature }, "Voyage AI couldn't be reached");
      throw new AiCallError("Voyage AI couldn't be reached.", "unreachable");
    }
    const requestId = res.headers.get("x-request-id");
    if (!res.ok) {
      await logCall({
        ctx,
        provider: "VOYAGE",
        model,
        maskedCount,
        usage: { inputTokens: 0, outputTokens: 0 },
        costUsd: 0,
        latencyMs: Date.now() - started,
        status: "ERROR",
        errorCode: String(res.status),
        requestId,
      });
      throw new AiCallError(
        res.status === 401 || res.status === 403
          ? "The Voyage AI key was refused."
          : `Voyage AI answered ${res.status}. Try again.`,
        String(res.status),
      );
    }
    const body = (await res.json()) as {
      data: Array<{ embedding: number[]; index: number }>;
      usage?: { total_tokens?: number };
    };
    const usage = { inputTokens: body.usage?.total_tokens ?? 0, outputTokens: 0 };
    await logCall({
      ctx,
      provider: "VOYAGE",
      model,
      maskedCount,
      usage,
      costUsd: costOf(s.prices, model, usage),
      latencyMs: Date.now() - started,
      status: "OK",
      requestId,
    });
    const ordered = [...body.data].sort((a, b) => a.index - b.index);
    if (ordered.length !== batch.length || ordered.some((d) => d.embedding.length !== EMBEDDING_DIMENSIONS))
      throw new AiCallError("Voyage AI returned unexpected embeddings.", "bad_response");
    vectors.push(...ordered.map((d) => d.embedding));
  }
  return { vectors, model };
}

/** pgvector's text form: [0.1,0.2,...] */
export const toVector = (v: number[]) => `[${v.join(",")}]`;
