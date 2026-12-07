import "server-only";
import { z } from "zod";
import type { PMDoc, PMNode } from "@/features/docs/content/types";
import { setTags } from "@/features/docs/service/metadata";
import { savePage } from "@/features/docs/service/revisions";
import { createPage } from "@/features/docs/service/structure";
import { pageUrl } from "@/features/docs/urls";
import { linkPage } from "@/features/tickets/service/tickets";
import { DONE, ticketKey } from "@/features/tickets/state-machines";
import type { Actor } from "@/server/actor";
import { assertCanOn, can, visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import { BadRequestError, ForbiddenError, NotFoundError } from "@/server/errors";
import { budgetStatus } from "./budget";
import { KB_PROMPT } from "./prompts/kb";
import { AiUnavailableError, claudeStructured } from "./provider";
import { KbDraftInput } from "./schemas";
import { featureOn, loadAiSettings } from "./settings";
import { conversation, ticketData } from "./tickets";

/**
 * "Draft KB article" (PLAN.md §12.2): Claude fills the Known Error template from a resolved
 * ticket; the person picks the book each time, with the book of the most related page suggested
 * (decision 40). The page is created as theirs, sent to review even if they could publish
 * directly, tagged "ai-generated" and linked to the ticket.
 */

export const AI_TAG = "ai-generated";

function assertKb(actor: Actor) {
  if (actor.kind !== "user" || !can(actor, "ai.kbDraft")) throw new ForbiddenError();
}

async function resolvedTicket(ticketId: string) {
  const t = await db.ticket.findFirst({
    where: { id: ticketId, deletedAt: null },
    select: {
      id: true,
      type: true,
      number: true,
      title: true,
      status: true,
      resolvedAt: true,
      descriptionText: true,
      requesterId: true,
      resolutionCode: true,
      resolutionNotes: true,
      site: { select: { name: true } },
      service: { select: { name: true } },
    },
  });
  if (!t) throw new NotFoundError();
  const resolved = DONE.includes(t.status) || (t.status === "CLOSED" && !!t.resolvedAt);
  return { t, resolved };
}

/** Books the person can add pages to, and the one to suggest. */
export async function kbDraftOptions(actor: Actor, ticketId: string) {
  assertKb(actor);
  const s = await loadAiSettings();
  if (!featureOn(s, "kbDrafts")) return null;
  const { resolved } = await resolvedTicket(ticketId);
  if (!resolved) return null;
  const [creatable, related, drafts] = await Promise.all([
    db.resolvedPermission.findMany({
      where: { entityType: "BOOK", principalKey: { in: actor.principalKeys }, canCreate: true },
      select: { entityId: true },
      distinct: ["entityId"],
    }),
    db.aiSuggestion.findFirst({
      where: { ticketId, feature: "RECOMMENDATION", output: { path: ["type"], equals: "related" } },
      orderBy: { createdAt: "desc" },
      select: { output: true },
    }),
    db.aiSuggestion.findMany({
      where: { ticketId, feature: "KB_DRAFT" },
      orderBy: { createdAt: "desc" },
      select: { output: true },
    }),
  ]);
  const books = await db.book.findMany({
    where: { id: { in: creatable.map((c) => c.entityId) }, deletedAt: null },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  // The most related page's book, among the books they can add to.
  const pageIds = ((related?.output as { pages?: Array<{ pageId: string }> } | undefined)?.pages ?? []).map(
    (p) => p.pageId,
  );
  const visible = pageIds.length ? await visibleIds(actor, "PAGE") : new Set<string>();
  const relatedPages = pageIds.length
    ? await db.page.findMany({
        where: { id: { in: pageIds.filter((id) => visible.has(id)) }, deletedAt: null },
        select: { id: true, bookId: true },
      })
    : [];
  const bookIds = new Set(books.map((b) => b.id));
  const suggestedBookId =
    pageIds.map((id) => relatedPages.find((p) => p.id === id)?.bookId).find((b) => b && bookIds.has(b)) ?? null;

  // Drafts already made from this ticket that the person can see.
  const draftIds = drafts.map((d) => (d.output as { pageId: string }).pageId);
  const seen = draftIds.length ? await visibleIds(actor, "PAGE") : new Set<string>();
  const existing = draftIds.length
    ? await db.page.findMany({
        where: { id: { in: draftIds.filter((id) => seen.has(id)) }, deletedAt: null },
        select: { id: true, title: true, slug: true, book: { select: { slug: true } } },
      })
    : [];
  return {
    /** This month's AI budget is spent: drafting waits for the 1st (or a higher cap). */
    budgetBlocked: (await budgetStatus(s)).blocked,
    books,
    suggestedBookId,
    drafts: existing.map((p) => ({ pageId: p.id, title: p.title, url: pageUrl(p.book.slug, p.slug) })),
  };
}
export type KbDraftOptions = NonNullable<Awaited<ReturnType<typeof kbDraftOptions>>>;

export const kbSchema = z.object({
  title: z.string().max(120),
  symptoms: z.string().max(2000),
  cause: z.string().max(2000),
  workaround: z.array(z.string().max(500)).max(15),
  resolution: z.string().max(2000),
  appliesTo: z.object({ service: z.string().max(200), sites: z.string().max(200), versions: z.string().max(200) }),
});
export type KbArticle = z.infer<typeof kbSchema>;

const text = (s: string): PMNode[] => (s.trim() ? [{ type: "text", text: s.trim() }] : []);
const para = (s: string): PMNode => ({ type: "paragraph", content: text(s).length ? text(s) : undefined });
const heading = (s: string): PMNode => ({ type: "heading", attrs: { level: 2 }, content: text(s) });
/** Paragraphs from text with blank lines between them. */
const paras = (s: string) => {
  const parts = s.split(/\n{2,}/).filter((x) => x.trim());
  return parts.length ? parts.map(para) : [para("")];
};

/** The Known Error template's layout, filled in. `ai: false`: filled from a problem's own fields. */
export function knownErrorDoc(a: KbArticle, ticketKeyText: string, opts: { ai?: boolean } = {}): PMDoc {
  const cell = (type: "tableHeader" | "tableCell", s: string): PMNode => ({ type, content: [para(s)] });
  return {
    type: "doc",
    content: [
      {
        type: "callout",
        attrs: { variant: "info" },
        content: [
          para(
            opts.ai === false
              ? `Known error from problem ${ticketKeyText}. Update the resolution when the problem is fixed.`
              : `AI-generated draft from ticket ${ticketKeyText}. Check every step and remove anything that doesn't belong before approving.`,
          ),
        ],
      },
      heading("Symptoms"),
      ...paras(a.symptoms),
      heading("Cause"),
      ...paras(a.cause),
      heading("Workaround"),
      a.workaround.length
        ? {
            type: "orderedList",
            attrs: { start: 1 },
            content: a.workaround.map((w) => ({ type: "listItem", content: [para(w)] })),
          }
        : para("None."),
      heading("Resolution"),
      ...paras(a.resolution),
      heading("Applies to"),
      {
        type: "table",
        content: [
          { type: "tableRow", content: ["Service", "Sites", "Versions"].map((h) => cell("tableHeader", h)) },
          {
            type: "tableRow",
            content: [a.appliesTo.service, a.appliesTo.sites, a.appliesTo.versions].map((c) => cell("tableCell", c)),
          },
        ],
      },
    ],
  };
}

/** Drafts the article and creates the page for review. Returns where it is. */
export async function draftKbArticle(actor: Actor, raw: z.input<typeof KbDraftInput>) {
  assertKb(actor);
  const input = KbDraftInput.parse(raw);
  const s = await loadAiSettings();
  if (!featureOn(s, "kbDrafts")) throw new AiUnavailableError("off");
  const { t, resolved } = await resolvedTicket(input.ticketId);
  if (!resolved) throw new BadRequestError("Only resolved tickets can become KB articles.");
  await assertCanOn(actor, "create", { type: "BOOK", id: input.bookId });

  const key = ticketKey(t);
  const messages = await conversation(t.id, t.requesterId);
  const r = await claudeStructured({
    ctx: { feature: "KB_DRAFT", ticketId: t.id, userId: actor.userId },
    role: "answer",
    prompt: KB_PROMPT,
    effort: "medium",
    maxTokens: 8000,
    schema: kbSchema,
    messages: [
      {
        role: "user",
        content: [
          ticketData(t),
          ...messages,
          `<resolution>\n${[t.resolutionCode, t.resolutionNotes].filter(Boolean).join(": ").replace(/</g, "‹")}\n</resolution>`,
          t.service ? `Service on the ticket: ${t.service.name}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
  });
  const title = r.output.title.trim() || t.title;
  const page = await createPage(actor, { bookId: input.bookId, title });
  await savePage(
    actor,
    {
      pageId: page.id,
      title,
      content: knownErrorDoc(r.output, key),
      editorMode: "WYSIWYG",
      submit: true,
      summary: `AI draft from ${key}`,
    },
    { forReview: true },
  );
  await setTags(actor, { entity: { type: "PAGE", id: page.id }, tags: [{ name: AI_TAG, value: "" }] });
  await linkPage(actor, { ticketId: t.id, pageId: page.id });
  // An AI log record (like ai_call_logs): which page came from which ticket, for usage and evaluation.
  await db.aiSuggestion.create({
    data: {
      ticketId: t.id,
      feature: "KB_DRAFT",
      model: r.model,
      output: { pageId: page.id, bookId: input.bookId, title },
      status: "ACCEPTED",
      actedById: actor.userId,
      actedAt: new Date(),
      aiCallId: r.logId,
    },
  });
  const book = await db.book.findUniqueOrThrow({ where: { id: input.bookId }, select: { slug: true } });
  const slug = (await db.page.findUniqueOrThrow({ where: { id: page.id }, select: { slug: true } })).slug;
  return { pageId: page.id, title, url: pageUrl(book.slug, slug) };
}
