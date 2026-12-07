import "server-only";
import type { z } from "zod";
import { budgetStatus } from "@/features/ai/budget";
import { AI_TAG, kbSchema, knownErrorDoc, type KbArticle } from "@/features/ai/kb-draft";
import { KNOWN_ERROR_PROMPT } from "@/features/ai/prompts/known-error";
import { claudeStructured } from "@/features/ai/provider";
import { featureOn, loadAiSettings } from "@/features/ai/settings";
import { applyTags } from "@/features/docs/service/metadata";
import { savePageTx } from "@/features/docs/service/revisions";
import { createPageTx } from "@/features/docs/service/structure";
import { pageUrl } from "@/features/docs/urls";
import type { Ticket } from "@/generated/prisma/client";
import type { Actor } from "@/server/actor";
import { audit, changedFields } from "@/server/audit";
import { assertCan, can } from "@/server/authz";
import { recomputeResolvedPermissions } from "@/server/authz/resolved-permissions";
import { db, type Tx } from "@/server/db";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/server/errors";
import { logger } from "@/server/logger";
import { mutate, unchanged } from "@/server/mutate";
import { getSetting, writeSetting } from "@/server/settings";
import {
  CreateProblemInput,
  CreateTicketInput,
  KnownErrorInput,
  ProblemDetailsInput,
  ProblemIncidentInput,
  UnlinkIncidentInput,
} from "../schemas";
import { canMove, FINAL, ticketKey } from "../state-machines";
import { htmlToText } from "../text";
import { applyStatus, createTicketTx, findTicketId, loadForUpdate } from "./tickets";

/**
 * Problems (PLAN.md §13.1 G): the record behind recurring incidents. Root cause, workaround and
 * linked incidents (incident "caused by" problem); Known error publishes a KB page from the
 * Known Error template; resolving can resolve the open incidents too (tickets.ts changeStatus).
 * Agents work them (tickets.work); there are no SLA clocks.
 */

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

async function assertProblem(tx: Tx, actor: Actor, id: string) {
  const t = await loadForUpdate(tx, actor, id, "ticket.update");
  if (t.type !== "PROBLEM") throw new BadRequestError("That isn't a problem.");
  return t;
}

/** A new problem, linked to the incidents it's raised from (the queue's bulk bar, the digest). */
export async function createProblem(actor: Actor, raw: CreateProblemInput) {
  assertCan(actor, "tickets.work");
  const input = CreateProblemInput.parse(raw);
  const ids = [...new Set(input.incidentIds)];
  const incidents = ids.length
    ? await db.ticket.findMany({ where: { id: { in: ids }, deletedAt: null }, orderBy: { number: "asc" } })
    : [];
  if (incidents.length !== ids.length) throw new NotFoundError("Ticket not found.");
  if (incidents.some((t) => t.type !== "INCIDENT")) throw new BadRequestError("Only incidents can go on a problem.");
  const first = incidents[0];
  const title = input.title ?? first?.title;
  if (!title) throw new BadRequestError("Give the problem a short title.");
  const descriptionHtml = incidents.length
    ? `<p>Raised from ${incidents.length === 1 ? "this incident" : `these ${incidents.length} incidents`}:</p><ul>${incidents
        .map((t) => `<li>${ticketKey(t)}: ${escapeHtml(t.title)}</li>`)
        .join("")}</ul>`
    : "";
  return mutate(actor, async (tx) => {
    const p = await createTicketTx(
      tx,
      actor,
      CreateTicketInput.parse({
        type: "PROBLEM",
        title,
        descriptionHtml,
        requesterId: actor.userId,
        assigneeId: actor.userId,
        siteId: incidents.every((t) => t.siteId === first?.siteId) ? first?.siteId : null,
        serviceId: first?.serviceId,
        categoryId: first?.categoryId,
        subcategoryId: first?.subcategoryId,
      }),
    );
    for (const inc of incidents) {
      await tx.ticketLink.create({
        data: { fromTicketId: inc.id, toTicketId: p.id, kind: "CAUSED_BY", createdById: actor.userId },
      });
    }
    if (incidents.length) {
      await audit(tx, {
        action: "problem.link",
        entityType: "ticket",
        entityId: p.id,
        summary: `${p.key} linked to ${incidents.map(ticketKey).join(", ")}`,
      });
    }
    return p;
  });
}

/** Root cause and workaround. */
export async function updateProblemDetails(actor: Actor, raw: ProblemDetailsInput) {
  const input = ProblemDetailsInput.parse(raw);
  return mutate(actor, async (tx) => {
    const t = await assertProblem(tx, actor, input.id);
    if (FINAL.includes(t.status)) throw new ConflictError("This problem is closed.");
    const before = (await tx.problemDetails.findUnique({ where: { ticketId: t.id } })) ?? {
      rootCause: null,
      workaround: null,
    };
    const next = { rootCause: input.rootCause || null, workaround: input.workaround || null };
    const diff = changedFields({ rootCause: before.rootCause, workaround: before.workaround }, next);
    if (!Object.keys(diff.after).length) {
      unchanged();
      return;
    }
    await tx.problemDetails.upsert({ where: { ticketId: t.id }, create: { ticketId: t.id, ...next }, update: next });
    await audit(tx, {
      action: "problem.update",
      entityType: "ticket",
      entityId: t.id,
      summary: `${ticketKey(t)}: ${Object.keys(diff.after)
        .map((k) => (k === "rootCause" ? "root cause" : k))
        .join(" and ")} updated`,
      ...diff,
    });
  });
}

/** Puts an incident on the problem (the incident is "caused by" it). */
export async function linkIncident(actor: Actor, raw: z.input<typeof ProblemIncidentInput>) {
  const input = ProblemIncidentInput.parse(raw);
  return mutate(actor, async (tx) => {
    const p = await assertProblem(tx, actor, input.problemId);
    if (FINAL.includes(p.status)) throw new ConflictError("This problem is closed.");
    const incId = await findTicketId(tx, input.incident);
    if (!incId) throw new NotFoundError(`There's no ticket ${input.incident}.`);
    const inc = await loadForUpdate(tx, actor, incId, "ticket.update");
    if (inc.type !== "INCIDENT") throw new BadRequestError(`${ticketKey(inc)} isn't an incident.`);
    const exists = await tx.ticketLink.findFirst({
      where: { fromTicketId: inc.id, toTicketId: p.id, kind: "CAUSED_BY" },
    });
    if (exists) throw new ConflictError(`${ticketKey(inc)} is already on this problem.`);
    await tx.ticketLink.create({
      data: { fromTicketId: inc.id, toTicketId: p.id, kind: "CAUSED_BY", createdById: actor.userId },
    });
    // The Known error page helps this incident too.
    const d = await tx.problemDetails.findUnique({ where: { ticketId: p.id } });
    if (d?.knownErrorPageId) await citePage(tx, actor, [inc.id], d.knownErrorPageId);
    await audit(tx, {
      action: "problem.link",
      entityType: "ticket",
      entityId: p.id,
      summary: `${ticketKey(p)} linked to ${ticketKey(inc)}`,
    });
    return { key: ticketKey(inc) };
  });
}

export async function unlinkIncident(actor: Actor, raw: z.input<typeof UnlinkIncidentInput>) {
  const input = UnlinkIncidentInput.parse(raw);
  return mutate(actor, async (tx) => {
    const p = await assertProblem(tx, actor, input.problemId);
    const link = await tx.ticketLink.findFirst({
      where: { fromTicketId: input.incidentId, toTicketId: p.id, kind: "CAUSED_BY" },
      include: { from: { select: { type: true, number: true } } },
    });
    if (!link) throw new NotFoundError("That incident isn't on this problem.");
    await tx.ticketLink.delete({ where: { id: link.id } });
    await audit(tx, {
      action: "problem.unlink",
      entityType: "ticket",
      entityId: p.id,
      summary: `${ticketKey(link.from)} taken off ${ticketKey(p)}`,
    });
  });
}

async function citePage(tx: Tx, actor: Actor, ticketIds: string[], pageId: string) {
  for (const ticketId of ticketIds) {
    const exists = await tx.ticketPageLink.findFirst({ where: { ticketId, pageId, anchor: null } });
    if (!exists) await tx.ticketPageLink.create({ data: { ticketId, pageId, createdById: actor.userId } });
  }
}

// ─────────────────────────────────────────────── Known error

/**
 * The book Known error pages go in: the one chosen in Admin → Changes, else the "Known errors"
 * book IT Hub makes the first time (IT staff only: agents add and edit pages, Knowledge
 * Managers and Admins everything; employees don't see it).
 */
export async function knownErrorBook(actor: Actor): Promise<string> {
  const chosen = await getSetting("problems.knownErrorBookId");
  if (chosen && (await db.book.findFirst({ where: { id: chosen, deletedAt: null }, select: { id: true } })))
    return chosen;
  return mutate(actor, async (tx) => {
    // One at a time, so two Known errors at once don't make two books.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ithub.known-error-book'))`;
    const now = (await tx.setting.findUnique({ where: { key: "problems.knownErrorBookId" } }))?.value;
    if (typeof now === "string" && now && now !== chosen) {
      const live = await tx.book.findFirst({ where: { id: now, deletedAt: null }, select: { id: true } });
      if (live) {
        unchanged();
        return now;
      }
    }
    const book = await tx.book.create({
      data: {
        name: "Known errors",
        description: "Known errors from problem records: symptoms, cause and workaround. For IT staff.",
        slug: await freeSlug(tx, "known-errors"),
        createdById: actor.userId,
        updatedById: actor.userId,
      },
    });
    const all = { canView: true, canCreate: true, canUpdate: true, canDelete: true };
    await tx.permissionOverride.createMany({
      data: [
        { role: "AGENT" as const, canView: true, canCreate: true, canUpdate: true, canDelete: false },
        { role: "KNOWLEDGE_MANAGER" as const, ...all },
        { role: "ADMIN" as const, ...all },
      ].map((g) => ({ entityType: "BOOK" as const, bookId: book.id, principalType: "ROLE" as const, ...g })),
    });
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: "book.create",
      entityType: "book",
      entityId: book.id,
      summary: `${book.name} (for Known error pages; IT staff only)`,
      after: { ...book },
    });
    await writeSetting(tx, actor, "problems.knownErrorBookId", book.id);
    return book.id;
  });
}

async function freeSlug(tx: Tx, base: string) {
  for (let i = 1; ; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!(await tx.book.findFirst({ where: { slug }, select: { id: true } }))) return slug;
  }
}

type ProblemForPage = Ticket & {
  problemDetails: { rootCause: string | null; workaround: string | null } | null;
  service: { name: string } | null;
  linksIn: Array<{
    from: { id: string; type: Ticket["type"]; number: number; title: string; site: { name: string } | null };
  }>;
};

/** The template filled from the problem's own fields (AI off, or Claude unavailable). */
export function knownErrorFromFields(t: ProblemForPage): KbArticle {
  const d = t.problemDetails;
  const incidents = t.linksIn.map((l) => l.from);
  const description = htmlToText(t.descriptionHtml).trim();
  const symptoms = incidents.length
    ? `Reported as:\n\n${incidents.map((i) => `${i.title} (${ticketKey(i)})`).join("\n\n")}`
    : description || t.title;
  const sites = [...new Set(incidents.map((i) => i.site?.name).filter((x): x is string => !!x))];
  return {
    title: t.title,
    symptoms,
    cause: d?.rootCause?.trim() || "Not confirmed.",
    workaround: (d?.workaround ?? "")
      .split(/\n+/)
      .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "").trim())
      .filter(Boolean)
      .slice(0, 15),
    resolution: "Not fixed yet. Use the workaround; this page is updated when the problem is resolved.",
    appliesTo: { service: t.service?.name ?? "", sites: sites.join(", "), versions: "" },
  };
}

const esc = (s: string) => s.replace(/</g, "‹").replace(/>/g, "›");

/** Claude writes the page when AI and KB drafts are on (and the budget allows); else the template. */
async function knownErrorArticle(actor: Actor, t: ProblemForPage): Promise<{ article: KbArticle; ai: boolean }> {
  const s = await loadAiSettings();
  if (!featureOn(s, "kbDrafts") || !can(actor, "ai.kbDraft") || (await budgetStatus(s)).blocked)
    return { article: knownErrorFromFields(t), ai: false };
  const d = t.problemDetails;
  const record = [
    `<problem key="${ticketKey(t)}">`,
    `Title: ${esc(t.title)}`,
    t.service ? `Service: ${esc(t.service.name)}` : "",
    `Description:\n${esc(htmlToText(t.descriptionHtml))}`,
    `Root cause:\n${esc(d?.rootCause ?? "")}`,
    `Workaround:\n${esc(d?.workaround ?? "")}`,
    `</problem>`,
    ...t.linksIn.map(
      (l) =>
        `<incident key="${ticketKey(l.from)}"${l.from.site ? ` site="${esc(l.from.site.name)}"` : ""}>${esc(l.from.title)}</incident>`,
    ),
  ]
    .filter(Boolean)
    .join("\n");
  try {
    const r = await claudeStructured({
      ctx: { feature: "KB_DRAFT", ticketId: t.id, userId: actor.userId },
      role: "answer",
      prompt: KNOWN_ERROR_PROMPT,
      effort: "medium",
      maxTokens: 8000,
      schema: kbSchema,
      messages: [{ role: "user", content: record }],
    });
    return { article: { ...r.output, title: r.output.title.trim() || t.title }, ai: true };
  } catch (err) {
    logger.warn({ err, ticketId: t.id }, "Known error page: Claude unavailable, filled from the problem's fields");
    return { article: knownErrorFromFields(t), ai: false };
  }
}

/**
 * Known error: the problem moves to Known error and gets its KB page, in one transaction. The
 * page is written by Claude (then always reviewed, as "Draft KB article") or filled from the
 * problem's fields (then decision 5: Knowledge Managers and Admins publish directly, an agent's
 * page goes to review). The problem and its incidents cite the page. Moving back to Known error
 * later keeps the page it has.
 */
export async function markKnownError(actor: Actor, raw: z.input<typeof KnownErrorInput>, now = new Date()) {
  const input = KnownErrorInput.parse(raw);
  assertCan(actor, "tickets.work");
  const t = await db.ticket.findFirst({
    where: { id: input.id, deletedAt: null },
    include: {
      problemDetails: true,
      service: { select: { name: true } },
      linksIn: {
        where: { kind: "CAUSED_BY", from: { deletedAt: null, type: "INCIDENT" } },
        include: {
          from: { select: { id: true, type: true, number: true, title: true, site: { select: { name: true } } } },
        },
      },
    },
  });
  if (!t) throw new NotFoundError("Ticket not found.");
  if (t.type !== "PROBLEM") throw new BadRequestError("Only a problem can be a known error.");
  if (!canMove("PROBLEM", t.status, "KNOWN_ERROR"))
    throw new ConflictError("A problem becomes a known error while it's new or being investigated.");
  const d = t.problemDetails;
  if (!d?.rootCause?.trim() && !d?.workaround?.trim())
    throw new BadRequestError("Write the root cause or the workaround first: the Known error page is made from them.");
  const existing = d?.knownErrorPageId
    ? await db.page.findFirst({ where: { id: d.knownErrorPageId, deletedAt: null }, select: { id: true } })
    : null;

  let made: { article: KbArticle; ai: boolean; bookId: string } | null = null;
  if (!existing) {
    const bookId = await knownErrorBook(actor);
    if (!(await can(actor, "create", { type: "BOOK", id: bookId })))
      throw new ForbiddenError("You can't add pages to the Known errors book. Ask an Admin to give agents access.");
    made = { ...(await knownErrorArticle(actor, t)), bookId };
  }

  const key = ticketKey(t);
  return mutate(actor, async (tx) => {
    const fresh = await assertProblem(tx, actor, t.id);
    await applyStatus(tx, actor, fresh, { status: "KNOWN_ERROR" }, now);
    if (!made) {
      return { pageId: existing!.id, created: false, live: null };
    }
    const page = await createPageTx(tx, actor, { bookId: made.bookId, title: made.article.title });
    const saved = await savePageTx(
      tx,
      actor,
      {
        pageId: page.id,
        title: made.article.title,
        content: knownErrorDoc(made.article, key, { ai: made.ai }),
        editorMode: "WYSIWYG",
        submit: true,
        summary: `Known error from ${key}`,
      },
      { forReview: made.ai },
    );
    if (made.ai) await applyTags(tx, actor, { type: "PAGE", id: page.id }, [{ name: AI_TAG, value: "" }]);
    await citePage(tx, actor, [t.id, ...t.linksIn.map((l) => l.from.id)], page.id);
    await tx.problemDetails.upsert({
      where: { ticketId: t.id },
      create: { ticketId: t.id, knownErrorPageId: page.id, knownErrorAt: now },
      update: { knownErrorPageId: page.id, knownErrorAt: now },
    });
    await audit(tx, {
      action: "problem.known_error",
      entityType: "ticket",
      entityId: t.id,
      summary: `${key}: Known error page "${made.article.title}" ${saved.live ? "published" : "sent to review"}${made.ai ? " (written by Claude)" : ""}`,
      after: { pageId: page.id, live: saved.live, ai: made.ai },
    });
    const book = await tx.book.findUniqueOrThrow({ where: { id: made.bookId }, select: { slug: true } });
    return { pageId: page.id, created: true, live: saved.live, url: pageUrl(book.slug, page.slug) };
  });
}
