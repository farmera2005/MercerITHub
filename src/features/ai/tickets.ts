import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { LEVELS } from "@/features/tickets/schemas";
import { ticketKey } from "@/features/tickets/state-machines";
import { systemActor } from "@/server/actor";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { afterCommit, mutate } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { getSetting } from "@/server/settings";
import { audit } from "@/server/audit";
import { PROBLEM_SUMMARY_PROMPT, THREAD_SUMMARY_PROMPT, TRIAGE_PROMPT } from "./prompts/tickets";
import { AiCallError, AiUnavailableError, claudeStructured, claudeText, embed, toVector } from "./provider";
import { retrieveChunksWith } from "./retrieval";
import { featureOn, loadAiSettings, type AiSettings } from "./settings";

/**
 * AI on tickets (PLAN.md §12.2): triage, possible duplicates, related pages and resolved tickets
 * on create; the resolved-ticket corpus on resolve; thread summaries. All suggestions: nothing is
 * changed without an agent's click, except the category when an Admin turns auto-apply on.
 */

// ── queueing (called from the ticket service, inside its mutate())

/** On create: triage and the rest, at once (the 15-second target). */
export function queueTicketCreated(ticketId: string): void {
  afterCommit(async () => {
    if (await getSetting("ai.enabled")) await enqueue("ai", "ticketCreated", { ticketId }, { removeOnComplete: true });
  });
}

/** On resolve: the problem summary and the resolved-ticket embedding. */
export function queueTicketResolved(ticketId: string): void {
  afterCommit(async () => {
    if (await getSetting("ai.enabled")) await enqueue("ai", "ticketResolved", { ticketId }, { removeOnComplete: true });
  });
}

/** After a new message: the thread summary, debounced (one job per ticket waits 60 s). */
export function queueTicketSummary(ticketId: string): void {
  afterCommit(async () => {
    if (await getSetting("ai.enabled"))
      await enqueue(
        "ai",
        "ticketSummary",
        { ticketId },
        { jobId: `summary-${ticketId}`, delay: 60_000, removeOnComplete: true, removeOnFail: true },
      );
  });
}

// ── ticket text, as data

interface TicketForAi {
  id: string;
  type: "INCIDENT" | "SERVICE_REQUEST" | "PROBLEM" | "CHANGE";
  number: number;
  title: string;
  descriptionText: string;
  createdAt: Date;
  siteId: string | null;
  serviceId: string | null;
  site: { name: string } | null;
  requesterId: string;
}

const esc = (s: string) => s.replace(/</g, "‹").replace(/>/g, "›"); // no closing our tags from inside

export function ticketData(
  t: Pick<TicketForAi, "type" | "number" | "title" | "descriptionText"> & { site?: { name: string } | null },
) {
  return `<ticket key="${ticketKey(t)}">\nTitle: ${esc(t.title)}${t.site ? `\nSite: ${esc(t.site.name)}` : ""}\nDescription:\n${esc(t.descriptionText)}\n</ticket>`;
}

/** The conversation as <message> blocks; never system lines or messages marked "don't send to AI". */
export async function conversation(ticketId: string, requesterId: string, opts: { publicOnly?: boolean } = {}) {
  const comments = await db.ticketComment.findMany({
    where: {
      ticketId,
      isSystem: false,
      doNotSendToAi: false,
      ...(opts.publicOnly ? { visibility: "PUBLIC" as const } : {}),
    },
    orderBy: { createdAt: "asc" },
    select: { visibility: true, bodyText: true, authorId: true, createdAt: true },
  });
  return comments.map(
    (c) =>
      `<message from="${c.authorId === requesterId ? "requester" : "IT"}" ${c.visibility === "INTERNAL" ? 'visibility="internal note"' : ""}>\n${esc(c.bodyText)}\n</message>`,
  );
}

const loadTicket = (id: string) =>
  db.ticket.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      type: true,
      number: true,
      title: true,
      descriptionText: true,
      createdAt: true,
      siteId: true,
      serviceId: true,
      categoryId: true,
      requesterId: true,
      status: true,
      resolutionCode: true,
      resolutionNotes: true,
      site: { select: { name: true } },
      service: { select: { name: true } },
      category: { select: { name: true } },
    },
  });

/** Replaces the ticket's current suggestion of one kind (one live suggestion per feature). */
async function putSuggestion(
  ticketId: string,
  feature: "TRIAGE" | "DUPLICATES" | "SUMMARY" | "RECOMMENDATION",
  data: { model: string; output: object; confidence?: object; sources?: object; aiCallId?: string | null },
  kind?: string,
) {
  // Suggestions are the AI's notes on a ticket, written directly like the call log; applying one is
  // audited where it changes the ticket.
  await db.$transaction(async (tx) => {
    const old = await tx.aiSuggestion.findMany({ where: { ticketId, feature }, select: { id: true, output: true } });
    const same = old.filter((o) => !kind || (o.output as { type?: string }).type === kind).map((o) => o.id);
    if (same.length) await tx.aiSuggestion.deleteMany({ where: { id: { in: same } } });
    await tx.aiSuggestion.create({
      data: {
        ticketId,
        feature,
        model: data.model,
        output: data.output,
        confidence: data.confidence,
        sources: data.sources,
        aiCallId: data.aiCallId ?? null,
      },
    });
  });
}

// ── triage

export interface TriageOptions {
  categories: Array<{ id: string; label: string; parentId: string | null }>;
  services: Array<{ id: string; label: string }>;
  sites: Array<{ id: string; label: string }>;
  /** `label` (with the description) is what Claude picks from; `name` is what agents see. */
  groups: Array<{ id: string; label: string; name: string }>;
}

async function triageOptions(type: string): Promise<TriageOptions> {
  const [cats, services, sites, groups] = await Promise.all([
    db.category.findMany({
      where: { isActive: true, appliesTo: { has: type as "INCIDENT" } },
      select: { id: true, name: true, parentId: true, parent: { select: { name: true } } },
    }),
    db.service.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
    db.site.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
    db.group.findMany({
      where: { isActive: true, isAssignmentGroup: true },
      select: { id: true, name: true, description: true },
    }),
  ]);
  const unique = <T extends { label: string }>(xs: T[]) => {
    const seen = new Map<string, number>();
    return xs.map((x) => {
      const n = (seen.get(x.label) ?? 0) + 1;
      seen.set(x.label, n);
      return n > 1 ? { ...x, label: `${x.label} (${n})` } : x;
    });
  };
  return {
    categories: unique(
      cats.map((c) => ({ id: c.id, parentId: c.parentId, label: c.parent ? `${c.parent.name} > ${c.name}` : c.name })),
    ),
    services: unique(services.map((s) => ({ id: s.id, label: s.name }))),
    sites: unique(sites.map((s) => ({ id: s.id, label: s.name }))),
    groups: unique(
      groups.map((g) => ({ id: g.id, name: g.name, label: g.description ? `${g.name}: ${g.description}` : g.name })),
    ),
  };
}

const pick = (labels: string[]) =>
  z.object({
    choice: labels.length ? z.enum(labels as [string, ...string[]]).nullable() : z.null(),
    confidence: z.number().min(0).max(1),
    reason: z.string().max(200),
  });
const level = z.object({ choice: z.enum(LEVELS), confidence: z.number().min(0).max(1), reason: z.string().max(200) });

/** The structured-output schema for one ticket: the options' labels are the only choices. */
export function triageSchema(o: TriageOptions) {
  return z.object({
    category: pick(o.categories.filter((c) => !c.parentId).map((c) => c.label)),
    subcategory: pick(o.categories.filter((c) => c.parentId).map((c) => c.label)),
    service: pick(o.services.map((s) => s.label)),
    site: pick(o.sites.map((s) => s.label)),
    group: pick(o.groups.map((g) => g.label)),
    urgency: level,
    impact: level,
  });
}

export type TriageField = "category" | "subcategory" | "service" | "site" | "group" | "urgency" | "impact";

/** What triage suggests, as ticket field values (IDs), with confidence and reasons. */
export interface TriageOutput {
  fields: Partial<Record<TriageField, { value: string; label: string; confidence: number; reason: string }>>;
}

export function triageToFields(o: TriageOptions, out: z.infer<ReturnType<typeof triageSchema>>): TriageOutput {
  const byLabel = (xs: Array<{ id: string; label: string }>, label: string | null) =>
    label ? xs.find((x) => x.label === label) : undefined;
  const fields: TriageOutput["fields"] = {};
  const set = (
    f: TriageField,
    x: { id: string; label: string; name?: string } | undefined,
    r: { confidence: number; reason: string },
  ) => {
    if (x) fields[f] = { value: x.id, label: x.name ?? x.label, confidence: r.confidence, reason: r.reason };
  };
  set("category", byLabel(o.categories, out.category.choice), out.category);
  set("subcategory", byLabel(o.categories, out.subcategory.choice), out.subcategory);
  set("service", byLabel(o.services, out.service.choice), out.service);
  set("site", byLabel(o.sites, out.site.choice), out.site);
  set("group", byLabel(o.groups, out.group.choice), out.group);
  fields.urgency = { value: out.urgency.choice, label: out.urgency.choice.toLowerCase(), ...out.urgency };
  fields.impact = { value: out.impact.choice, label: out.impact.choice.toLowerCase(), ...out.impact };
  // A subcategory must belong to the suggested (or current) category; drop it otherwise.
  const sub = fields.subcategory && o.categories.find((c) => c.id === fields.subcategory!.value);
  if (sub && fields.category && sub.parentId !== fields.category.value) delete fields.subcategory;
  return { fields };
}

async function triage(s: AiSettings, t: NonNullable<Awaited<ReturnType<typeof loadTicket>>>) {
  const options = await triageOptions(t.type);
  const list = (title: string, xs: Array<{ label: string }>) =>
    `${title}:\n${xs.length ? xs.map((x) => `- ${x.label}`).join("\n") : "(none)"}`;
  const r = await claudeStructured({
    ctx: { feature: "TRIAGE", ticketId: t.id },
    role: "fast",
    prompt: TRIAGE_PROMPT,
    effort: "low",
    maxTokens: 2000,
    schema: triageSchema(options),
    messages: [
      {
        role: "user",
        content: [
          list(
            "Categories",
            options.categories.filter((c) => !c.parentId),
          ),
          list(
            "Subcategories (Category > Subcategory)",
            options.categories.filter((c) => c.parentId),
          ),
          list("Services", options.services),
          list("Sites", options.sites),
          list("Assignment groups", options.groups),
          ticketData(t),
        ].join("\n\n"),
      },
    ],
  });
  const output = triageToFields(options, r.output);
  await putSuggestion(t.id, "TRIAGE", {
    model: r.model,
    output: output as unknown as object,
    confidence: Object.fromEntries(Object.entries(output.fields).map(([k, v]) => [k, v.confidence])),
    aiCallId: r.logId,
  });

  // Category auto-apply (spec): only when an Admin turned it on, only if the ticket has none.
  const cat = output.fields.category;
  if (s.autoApplyCategory && cat && cat.confidence >= s.autoApplyThreshold && !t.categoryId) {
    const actor = systemActor();
    await mutate(actor, async (tx) => {
      const { count } = await tx.ticket.updateMany({
        where: { id: t.id, categoryId: null },
        data: { categoryId: cat.value },
      });
      if (!count) return;
      await tx.ticketComment.create({
        data: {
          ticketId: t.id,
          visibility: "INTERNAL",
          channel: "API",
          isSystem: true,
          bodyHtml: `<p>Category set by AI triage: ${esc(cat.label)} (${Math.round(cat.confidence * 100)}% confident).</p>`,
          bodyText: `Category set by AI triage: ${cat.label} (${Math.round(cat.confidence * 100)}% confident).`,
        },
      });
      await audit(tx, {
        action: "ticket.update",
        entityType: "ticket",
        entityId: t.id,
        summary: `${ticketKey(t)}: category set by AI triage`,
        after: { categoryId: cat.value },
      });
    });
  }
}

// ── embeddings, duplicates, related

async function upsertTicketVector(ticketId: string, kind: "new" | "resolved", model: string, vector: number[]) {
  await db.$executeRaw`
    INSERT INTO vec.ticket_embeddings (ticket_id, kind, model, embedding)
    VALUES (${ticketId}::uuid, ${kind}, ${model}, ${toVector(vector)}::vector)
    ON CONFLICT (ticket_id, kind) DO UPDATE SET model = EXCLUDED.model, embedding = EXCLUDED.embedding`;
}

/** Open tickets from the 24 hours before this one, most similar first (spec: duplicates). */
export const DUPLICATE_MIN_SIMILARITY = 0.75;
async function duplicates(t: TicketForAi, model: string, vector: number[]) {
  const rows = await db.$queryRaw<
    Array<{
      id: string;
      type: string;
      number: number;
      title: string;
      site_id: string | null;
      service_id: string | null;
      distance: number;
    }>
  >`
    SELECT tk.id, tk.type::text, tk.number, tk.title, tk.site_id, tk.service_id, e.embedding <=> ${toVector(vector)}::vector AS distance
    FROM vec.ticket_embeddings e
    JOIN tickets tk ON tk.id = e.ticket_id
    WHERE e.kind = 'new' AND e.model = ${model} AND tk.id <> ${t.id}::uuid AND tk.deleted_at IS NULL
      AND tk.created_at BETWEEN ${new Date(t.createdAt.getTime() - 24 * 3600_000)} AND ${t.createdAt}
      AND tk.status NOT IN ('RESOLVED', 'CLOSED', 'FULFILLED', 'REJECTED', 'CANCELLED')
    ORDER BY distance
    LIMIT 10`;
  return rows
    .map((r) => {
      const similarity = 1 - Number(r.distance);
      const sameSite = !!t.siteId && r.site_id === t.siteId;
      const sameService = !!t.serviceId && r.service_id === t.serviceId;
      return {
        ticketId: r.id,
        key: ticketKey({ type: r.type as "INCIDENT", number: r.number }),
        title: r.title,
        similarity,
        sameSite,
        sameService,
        score: similarity + (sameSite ? 0.05 : 0) + (sameService ? 0.05 : 0),
      };
    })
    .filter((d) => d.similarity >= DUPLICATE_MIN_SIMILARITY)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}

/** Resolved tickets most like this text (vector), with how they were fixed. */
export async function similarResolved(model: string, vector: number[], excludeId: string | null, limit = 5) {
  const rows = await db.$queryRaw<Array<{ id: string; distance: number }>>`
    SELECT e.ticket_id AS id, e.embedding <=> ${toVector(vector)}::vector AS distance
    FROM vec.ticket_embeddings e
    JOIN tickets tk ON tk.id = e.ticket_id
    WHERE e.kind = 'resolved' AND e.model = ${model} AND tk.deleted_at IS NULL
      ${excludeId ? Prisma.sql`AND tk.id <> ${excludeId}::uuid` : Prisma.empty}
    ORDER BY distance
    LIMIT ${limit}`;
  return rows.map((r) => ({ ticketId: r.id, similarity: 1 - Number(r.distance) }));
}

/** On create: the ticket's embeddings, possible duplicates, related pages and resolved tickets. */
async function relate(s: AiSettings, t: NonNullable<Awaited<ReturnType<typeof loadTicket>>>) {
  const text = `${t.title}\n\n${t.descriptionText}`;
  const [doc, query] = await Promise.all([
    embed({ feature: "EMBEDDING", ticketId: t.id }, [text], "document"),
    featureOn(s, "ticketPanel") ? embed({ feature: "EMBEDDING", ticketId: t.id }, [text], "query") : null,
  ]);
  await upsertTicketVector(t.id, "new", doc.model, doc.vectors[0]!);
  if (featureOn(s, "duplicates")) {
    const dups = await duplicates(t, doc.model, doc.vectors[0]!);
    await putSuggestion(t.id, "DUPLICATES", { model: doc.model, output: { candidates: dups } });
  }
  if (query) {
    // Related pages are found with Admin rights and filtered for each viewer when shown.
    const chunks = await retrieveChunksWith(
      systemActor(),
      text,
      { vector: query.vectors[0]!, model: query.model },
      { limit: 8 },
    );
    const pages = [...new Map(chunks.map((c) => [c.pageId, c])).values()].slice(0, 5);
    const tickets = await similarResolved(query.model, query.vectors[0]!, t.id);
    await putSuggestion(
      t.id,
      "RECOMMENDATION",
      {
        model: query.model,
        output: {
          type: "related",
          pages: pages.map((c) => ({ pageId: c.pageId, anchor: c.anchor, chunkId: c.chunkId, score: c.score })),
          tickets,
        },
      },
      "related",
    );
  }
}

/** The ticketCreated job: triage and relate in parallel; each part fails on its own. */
export async function onTicketCreated(ticketId: string): Promise<{ triaged: boolean; related: boolean }> {
  const s = await loadAiSettings();
  const t = await loadTicket(ticketId);
  if (!t || !s.enabled) return { triaged: false, related: false };
  const settle = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      return true;
    } catch (err) {
      if (err instanceof AiUnavailableError) return false;
      logger.warn(
        { err: err instanceof AiCallError ? err.message : err, ticketId, part: name },
        "ticket AI step failed",
      );
      return false;
    }
  };
  const [triaged, related] = await Promise.all([
    featureOn(s, "triage") ? settle("triage", () => triage(s, t)) : false,
    featureOn(s, "duplicates") || featureOn(s, "ticketPanel") ? settle("relate", () => relate(s, t)) : false,
  ]);
  return { triaged, related };
}

// ── resolved tickets: the second corpus

export async function onTicketResolved(ticketId: string): Promise<boolean> {
  const s = await loadAiSettings();
  const t = await loadTicket(ticketId);
  if (!t || !s.enabled || !featureOn(s, "ticketPanel")) return false;
  const messages = await conversation(t.id, t.requesterId);
  try {
    const r = await claudeText({
      ctx: { feature: "SUMMARY", ticketId: t.id },
      role: "fast",
      prompt: PROBLEM_SUMMARY_PROMPT,
      effort: "low",
      maxTokens: 600,
      messages: [{ role: "user", content: [ticketData(t), ...messages].join("\n\n") }],
    });
    const summary = r.text.trim();
    const resolution = [t.resolutionCode, t.resolutionNotes].filter(Boolean).join(": ");
    const text = [
      `Problem: ${summary}`,
      `Resolution: ${resolution}`,
      t.category && `Category: ${t.category.name}`,
      t.service && `Service: ${t.service.name}`,
    ]
      .filter(Boolean)
      .join("\n");
    const { vectors, model } = await embed({ feature: "EMBEDDING", ticketId: t.id }, [text], "document");
    await db.ticketKnowledge.upsert({
      where: { ticketId: t.id },
      create: {
        ticketId: t.id,
        summary,
        resolution,
        text,
        contentHash: "",
        embeddingModel: model,
        embeddedAt: new Date(),
      },
      update: { summary, resolution, text, embeddingModel: model, embeddedAt: new Date() },
    });
    await upsertTicketVector(t.id, "resolved", model, vectors[0]!);
    return true;
  } catch (err) {
    if (err instanceof AiUnavailableError) return false;
    throw err;
  }
}

// ── thread summaries

export const SUMMARY_MIN_MESSAGES = 6;
export const SUMMARY_MIN_WORDS = 1500;

export async function onTicketSummary(ticketId: string): Promise<boolean> {
  const s = await loadAiSettings();
  const t = await loadTicket(ticketId);
  if (!t || !featureOn(s, "summaries")) return false;
  const messages = await conversation(t.id, t.requesterId);
  const words = [t.descriptionText, ...messages].join(" ").split(/\s+/).length;
  if (messages.length < SUMMARY_MIN_MESSAGES && words < SUMMARY_MIN_WORDS) return false;
  try {
    const r = await claudeText({
      ctx: { feature: "SUMMARY", ticketId: t.id },
      role: "fast",
      prompt: THREAD_SUMMARY_PROMPT,
      effort: "low",
      maxTokens: 800,
      messages: [{ role: "user", content: [ticketData(t), ...messages].join("\n\n") }],
    });
    await putSuggestion(t.id, "SUMMARY", {
      model: r.model,
      output: { text: r.text.trim(), messages: messages.length },
      aiCallId: r.logId,
    });
    return true;
  } catch (err) {
    if (err instanceof AiUnavailableError) return false;
    throw err;
  }
}
