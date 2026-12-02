import "server-only";
import { z } from "zod";
import { pageUrl } from "@/features/docs/urls";
import { linkPage, updateTicket } from "@/features/tickets/service/tickets";
import { ticketKey } from "@/features/tickets/state-machines";
import type { Actor } from "@/server/actor";
import { can, visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import { BadRequestError, ForbiddenError, NotFoundError } from "@/server/errors";
import { logger } from "@/server/logger";
import { FIX_PROMPT, REPLY_PROMPT } from "./prompts/drafts";
import { AiCallError, AiUnavailableError, claudeStream, embed } from "./provider";
import { retrieveChunksWith } from "./retrieval";
import { featureOn, loadAiSettings } from "./settings";
import { budgetStatus } from "./budget";
import { AcceptTriageInput, DraftInput } from "./schemas";
import { citationMapper, pageSources, searchResults, sseStream, type Citation, type Source } from "./sources";
import { conversation, similarResolved, ticketData, type TriageField, type TriageOutput } from "./tickets";

/**
 * The ticket panel (PLAN.md §12.2): what triage suggests, possible duplicates, related pages and
 * resolved tickets, a thread summary, and Draft a fix / Draft a reply on request (decision 40).
 * For agents; everything shown is filtered for the viewer, and every draft is made with the
 * viewer's own permissions.
 *
 * Suggestion rows (status, feedback, drafts) are AI log records like ai_call_logs, so they are
 * written directly rather than through mutate()/audit(); the ticket changes they lead to (accepted
 * fields, linked pages) go through the tickets service and are audited there.
 */

function assertPanel(actor: Actor) {
  if (actor.kind !== "user" || !can(actor, "ai.ticketPanel")) throw new ForbiddenError();
}

type Fields = TriageOutput["fields"];

/** A stored draft; one saved without blocks shows as a single paragraph. */
function asDraft(output: unknown): Draft {
  const o = output as Partial<Draft>;
  const text = o.text ?? "";
  return { text, blocks: o.blocks ?? [{ text, cites: [] }], citations: o.citations ?? [] };
}

export async function getTicketAiPanel(actor: Actor, ticketId: string) {
  assertPanel(actor);
  const s = await loadAiSettings();
  if (
    !featureOn(s, "triage") &&
    !featureOn(s, "ticketPanel") &&
    !featureOn(s, "duplicates") &&
    !featureOn(s, "summaries")
  )
    return null;
  const [ticket, suggestions] = await Promise.all([
    db.ticket.findFirst({
      where: { id: ticketId, deletedAt: null },
      select: {
        id: true,
        createdAt: true,
        categoryId: true,
        subcategoryId: true,
        serviceId: true,
        siteId: true,
        assignmentGroupId: true,
        urgency: true,
        impact: true,
      },
    }),
    db.aiSuggestion.findMany({ where: { ticketId }, orderBy: { createdAt: "desc" } }),
  ]);
  if (!ticket) return null;
  const blocked = (await budgetStatus(s)).blocked;
  const of = (feature: string, type?: string) =>
    suggestions.find((x) => x.feature === feature && (!type || (x.output as { type?: string }).type === type));

  // Triage, next to what the ticket has now.
  const triageRow = of("TRIAGE");
  const current: Record<TriageField, string | null> = {
    category: ticket.categoryId,
    subcategory: ticket.subcategoryId,
    service: ticket.serviceId,
    site: ticket.siteId,
    group: ticket.assignmentGroupId,
    urgency: ticket.urgency,
    impact: ticket.impact,
  };
  const triage = triageRow
    ? {
        id: triageRow.id,
        status: triageRow.status,
        feedback: triageRow.feedback,
        fields: Object.entries((triageRow.output as unknown as TriageOutput).fields as Fields).map(([field, f]) => ({
          field: field as TriageField,
          ...f!,
          applied: current[field as TriageField] === f!.value,
        })),
      }
    : null;

  // Possible duplicates (agents see every ticket).
  const dupRow = of("DUPLICATES");
  const duplicates =
    (dupRow?.output as { candidates?: Array<{ ticketId: string; key: string; title: string; similarity: number }> })
      ?.candidates ?? [];

  // Related pages the viewer may see, and resolved tickets with how they were fixed.
  const relRow = of("RECOMMENDATION", "related");
  const rel = relRow?.output as
    | { pages: Array<{ pageId: string; anchor: string }>; tickets: Array<{ ticketId: string; similarity: number }> }
    | undefined;
  const visible = rel?.pages.length ? await visibleIds(actor, "PAGE") : new Set<string>();
  const linked = rel?.pages.length
    ? new Set(
        (await db.ticketPageLink.findMany({ where: { ticketId }, select: { pageId: true } })).map((l) => l.pageId),
      )
    : new Set<string>();
  const pageRows = rel?.pages.length
    ? await db.page.findMany({
        where: {
          id: { in: rel.pages.map((p) => p.pageId).filter((id) => visible.has(id)) },
          deletedAt: null,
          isSensitive: false,
        },
        select: { id: true, title: true, slug: true, book: { select: { slug: true, name: true } } },
      })
    : [];
  const pages = (rel?.pages ?? []).flatMap((p) => {
    const row = pageRows.find((r) => r.id === p.pageId);
    return row
      ? [
          {
            pageId: row.id,
            title: row.title,
            book: row.book.name,
            url: pageUrl(row.book.slug, row.slug, p.anchor),
            anchor: p.anchor,
            used: linked.has(row.id),
          },
        ]
      : [];
  });
  const knowledge = rel?.tickets.length
    ? await db.ticketKnowledge.findMany({
        where: { ticketId: { in: rel.tickets.map((t) => t.ticketId) } },
        select: {
          ticketId: true,
          summary: true,
          resolution: true,
          ticket: { select: { type: true, number: true, title: true } },
        },
      })
    : [];
  const resolved = (rel?.tickets ?? []).flatMap((t) => {
    const k = knowledge.find((x) => x.ticketId === t.ticketId);
    return k
      ? [
          {
            ticketId: k.ticketId,
            key: ticketKey(k.ticket),
            title: k.ticket.title,
            summary: k.summary,
            resolution: k.resolution,
          },
        ]
      : [];
  });

  const fixRow = of("RECOMMENDATION", "fix");
  const replyRow = of("DRAFT_REPLY");
  const summaryRow = of("SUMMARY");
  return {
    features: {
      triage: featureOn(s, "triage"),
      panel: featureOn(s, "ticketPanel"),
      duplicates: featureOn(s, "duplicates"),
      summaries: featureOn(s, "summaries"),
    },
    /** This month's budget is spent: Claude features pause; search-based ones keep working. */
    budgetBlocked: blocked,
    pending: !blocked && !triageRow && featureOn(s, "triage") && Date.now() - ticket.createdAt.getTime() < 60_000,
    triage,
    duplicates,
    relatedId: relRow?.id ?? null,
    pages,
    resolved,
    fix: fixRow
      ? { id: fixRow.id, feedback: fixRow.feedback, notes: fixRow.agentNotes, ...asDraft(fixRow.output) }
      : null,
    reply: replyRow
      ? { id: replyRow.id, feedback: replyRow.feedback, notes: replyRow.agentNotes, ...asDraft(replyRow.output) }
      : null,
    summary: summaryRow ? (summaryRow.output as { text: string }).text : null,
  };
}
export type TicketAiPanel = NonNullable<Awaited<ReturnType<typeof getTicketAiPanel>>>;

// ── accepting and rating

const FIELD_TO_INPUT: Record<TriageField, string> = {
  category: "categoryId",
  subcategory: "subcategoryId",
  service: "serviceId",
  site: "siteId",
  group: "assignmentGroupId",
  urgency: "urgency",
  impact: "impact",
};

/** Applies the chosen suggestions to the ticket (as the agent, audited by updateTicket). */
export async function acceptTriage(actor: Actor, raw: z.input<typeof AcceptTriageInput>) {
  assertPanel(actor);
  const input = AcceptTriageInput.parse(raw);
  const s = await db.aiSuggestion.findFirst({ where: { id: input.suggestionId, feature: "TRIAGE" } });
  if (!s?.ticketId) throw new NotFoundError();
  const fields = (s.output as unknown as TriageOutput).fields as Fields;
  const update: Record<string, string> = {};
  for (const f of input.fields) {
    const v = fields[f]?.value;
    if (v) update[FIELD_TO_INPUT[f]] = v;
  }
  if (!Object.keys(update).length) throw new BadRequestError("Nothing to apply.");
  await updateTicket(actor, { id: s.ticketId, ...update });
  const all = Object.keys(fields).every((f) => input.fields.includes(f as TriageField));
  await db.aiSuggestion.update({
    where: { id: s.id },
    data: { status: all ? "ACCEPTED" : "PARTIALLY_ACCEPTED", actedById: actor.userId, actedAt: new Date() },
  });
}

/** Helpful / not helpful on a suggestion (triage, a fix, a reply). */
export async function rateSuggestion(actor: Actor, suggestionId: string, feedback: "HELPFUL" | "NOT_HELPFUL") {
  assertPanel(actor);
  const { count } = await db.aiSuggestion.updateMany({ where: { id: suggestionId }, data: { feedback } });
  if (!count) throw new NotFoundError();
}

/** "Used this" on a related page: it becomes a "cites KB" link on the ticket. */
export async function linkRelatedPage(actor: Actor, raw: { ticketId: string; pageId: string; anchor?: string | null }) {
  assertPanel(actor);
  await linkPage(actor, raw);
  await db.aiSuggestion.updateMany({
    where: { ticketId: raw.ticketId, feature: "RECOMMENDATION", output: { path: ["type"], equals: "related" } },
    data: { status: "USED", actedById: actor.userId, actedAt: new Date() },
  });
}

// ── Draft a fix / Draft a reply (streamed)

/** A draft as stored and shown: paragraphs (content blocks) with the citations after each. */
export interface DraftBlock {
  text: string;
  cites: number[];
}
export interface Draft {
  text: string;
  blocks: DraftBlock[];
  citations: Citation[];
}

export type DraftEvent =
  | { event: "text"; data: { index: number; text: string } }
  | { event: "citation"; data: { index: number } & Citation }
  | { event: "done"; data: { suggestionId: string } }
  | { event: "error"; data: { message: string; reason: string } };

async function draft(
  actor: Actor,
  ticketId: string,
  raw: z.input<typeof DraftInput>,
  emit: (e: DraftEvent) => void,
  signal?: AbortSignal,
) {
  assertPanel(actor);
  const input = DraftInput.parse(raw);
  const s = await loadAiSettings();
  if (!featureOn(s, "ticketPanel")) {
    emit({ event: "error", data: { message: "The ticket panel is turned off.", reason: "off" } });
    return;
  }
  const t = await db.ticket.findFirst({
    where: { id: ticketId, deletedAt: null },
    select: {
      id: true,
      type: true,
      number: true,
      title: true,
      descriptionText: true,
      requesterId: true,
      site: { select: { name: true } },
    },
  });
  if (!t) throw new NotFoundError();

  // A reply to the requester is drafted from the public conversation only.
  const messages = await conversation(t.id, t.requesterId, { publicOnly: input.kind === "reply" });

  let sources: Source[] = [];
  let context = "";
  if (input.kind === "fix") {
    const text = `${t.title}\n\n${t.descriptionText}`;
    try {
      const q = await embed({ feature: "RECOMMENDATION", ticketId: t.id, userId: actor.userId }, [text], "query");
      const vec = { vector: q.vectors[0]!, model: q.model };
      const chunks = await retrieveChunksWith(actor, text, vec, { limit: 8 });
      const similar = await similarResolved(q.model, q.vectors[0]!, t.id, 4);
      const knowledge = await db.ticketKnowledge.findMany({
        where: { ticketId: { in: similar.map((x) => x.ticketId) } },
        select: {
          ticketId: true,
          summary: true,
          resolution: true,
          ticket: { select: { type: true, number: true, title: true } },
        },
      });
      sources = [
        ...pageSources(chunks),
        ...knowledge.map((k) => ({
          kind: "ticket" as const,
          ticketId: k.ticketId,
          key: ticketKey(k.ticket),
          title: k.ticket.title,
          summary: k.summary,
          resolution: k.resolution,
        })),
      ];
    } catch (err) {
      if (!(err instanceof AiUnavailableError || err instanceof AiCallError)) throw err;
      logger.warn({ err: err.message }, "draft a fix: no sources");
    }
  } else {
    const fix = await db.aiSuggestion.findFirst({
      where: { ticketId: t.id, feature: "RECOMMENDATION", output: { path: ["type"], equals: "fix" } },
      orderBy: { createdAt: "desc" },
    });
    if (fix)
      context = `The agent's working notes on a fix (for your context; don't quote them):\n${(fix.output as { text: string }).text}`;
  }

  const toCitation = citationMapper(sources);
  const citations: Citation[] = [];
  const blocks: DraftBlock[] = [];
  const block = (i: number) => {
    while (blocks.length <= i) blocks.push({ text: "", cites: [] });
    return blocks[i]!;
  };
  try {
    const result = await claudeStream({
      ctx: {
        feature: input.kind === "fix" ? "RECOMMENDATION" : "DRAFT_REPLY",
        ticketId: t.id,
        userId: actor.userId,
        sourceRefs: {
          pages: [...new Set(sources.flatMap((x) => (x.kind === "page" ? [x.chunk.pageId] : [])))],
          tickets: sources.flatMap((x) => (x.kind === "ticket" ? [x.ticketId] : [])),
        },
      },
      role: "answer",
      prompt: input.kind === "fix" ? FIX_PROMPT : REPLY_PROMPT,
      effort: input.kind === "fix" ? "medium" : "low",
      maxTokens: 6000,
      signal,
      messages: [
        {
          role: "user",
          content: [
            ...searchResults(sources),
            {
              type: "text",
              text: [ticketData(t), ...messages, context, input.notes ? `Agent's notes:\n${input.notes}` : ""]
                .filter(Boolean)
                .join("\n\n"),
            },
          ],
        },
      ],
      onEvent: (e) => {
        if (e.type === "text") {
          block(e.index).text += e.text;
          emit({ event: "text", data: { index: e.index, text: e.text } });
        } else {
          const c = toCitation(e.citation);
          if (!c) return;
          if (!citations.some((x) => x.n === c.n)) citations.push(c);
          if (!block(e.index).cites.includes(c.n)) block(e.index).cites.push(c.n);
          emit({ event: "citation", data: { index: e.index, ...c } });
        }
      },
    });
    // The draft is kept on the ticket for the other agents (one of each kind).
    const feature = input.kind === "fix" ? ("RECOMMENDATION" as const) : ("DRAFT_REPLY" as const);
    const row = await db.$transaction(async (tx) => {
      const old = await tx.aiSuggestion.findMany({
        where: { ticketId: t.id, feature },
        select: { id: true, output: true },
      });
      const replace = old.filter((o) => input.kind === "reply" || (o.output as { type?: string }).type === "fix");
      if (replace.length) await tx.aiSuggestion.deleteMany({ where: { id: { in: replace.map((o) => o.id) } } });
      return tx.aiSuggestion.create({
        data: {
          ticketId: t.id,
          feature,
          model: result.model,
          output: (input.kind === "fix"
            ? { type: "fix", text: result.text, blocks, citations }
            : { text: result.text, blocks, citations }) as unknown as object,
          agentNotes: input.notes ?? null,
          actedById: actor.userId,
          aiCallId: result.logId,
        },
        select: { id: true },
      });
    });
    emit({ event: "done", data: { suggestionId: row.id } });
  } catch (err) {
    if (err instanceof AiUnavailableError || err instanceof AiCallError) {
      emit({
        event: "error",
        data: { message: err.message, reason: err instanceof AiUnavailableError ? err.reason : err.code },
      });
      return;
    }
    if (signal?.aborted) return;
    logger.error({ err }, "draft failed");
    emit({ event: "error", data: { message: "Something went wrong. Try again.", reason: "error" } });
  }
}

export function draftStream(actor: Actor, ticketId: string, input: z.input<typeof DraftInput>, signal?: AbortSignal) {
  return sseStream<DraftEvent>(
    (emit) => draft(actor, ticketId, input, emit, signal),
    (err) => ({
      event: "error",
      data: { message: err instanceof NotFoundError ? "No such ticket." : (err as Error).message, reason: "error" },
    }),
  );
}
