import "server-only";
import { pageUrl } from "@/features/docs/urls";
import { absoluteUrl } from "@/features/tickets/email/outgoing";
import { notify } from "@/features/tickets/service/notify";
import { ticketKey } from "@/features/tickets/state-machines";
import { systemActor, type Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan, rolesWith } from "@/server/authz";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import { groupQuestions } from "./doc-gaps";
import { featureOn, loadAiSettings } from "./settings";
import { DUPLICATE_MIN_SIMILARITY } from "./tickets";

/**
 * The weekly digest (PLAN.md §12.2), Monday mornings in the app and by email to Knowledge
 * Managers: questions Ask couldn't answer or that were marked not helpful, recurring incidents
 * (3 or more similar ones in 30 days, by embedding similarity), and often-cited pages past their
 * review date. The same report is on /reports/digest.
 */

const DAY_MS = 86_400_000;
export const RECURRING_MIN_TICKETS = 3;
export const OFTEN_CITED_MIN = 2;

export interface Digest {
  from: Date;
  to: Date;
  questions: { notCovered: number; notHelpful: number; groups: Array<{ title: string; count: number }> };
  recurring: Array<{ title: string; count: number; tickets: Array<{ id: string; key: string; title: string }> }>;
  stalePages: Array<{ pageId: string; title: string; url: string; reviewDueAt: Date; cites: number }>;
}

export const digestIsEmpty = (d: Digest) => !d.questions.groups.length && !d.recurring.length && !d.stalePages.length;

/**
 * Incidents in the last 30 days, grouped where they're similar (union of similar pairs), that no
 * problem record covers yet (PLAN §13.1 G): each group offers "Create problem".
 */
async function recurringIncidents(model: string, now: Date): Promise<Digest["recurring"]> {
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const pairs = await db.$queryRaw<Array<{ a: string; b: string }>>`
    SELECT a.ticket_id AS a, b.ticket_id AS b
    FROM vec.ticket_embeddings a
    JOIN tickets ta ON ta.id = a.ticket_id
    JOIN vec.ticket_embeddings b ON b.kind = 'new' AND b.model = a.model AND b.ticket_id > a.ticket_id
    JOIN tickets tb ON tb.id = b.ticket_id
    WHERE a.kind = 'new' AND a.model = ${model}
      AND ta.type = 'INCIDENT' AND tb.type = 'INCIDENT'
      AND ta.deleted_at IS NULL AND tb.deleted_at IS NULL
      AND ta.merged_into_id IS NULL AND tb.merged_into_id IS NULL
      AND ta.created_at >= ${since} AND tb.created_at >= ${since}
      AND NOT EXISTS (SELECT 1 FROM ticket_links l JOIN tickets p ON p.id = l.to_ticket_id
                      WHERE l.from_ticket_id IN (ta.id, tb.id) AND l.kind = 'CAUSED_BY'
                        AND p.type = 'PROBLEM' AND p.deleted_at IS NULL)
      AND 1 - (a.embedding <=> b.embedding) >= ${DUPLICATE_MIN_SIMILARITY}`;
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  for (const { a, b } of pairs) {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map<string, string[]>();
  for (const id of new Set(pairs.flatMap((p) => [p.a, p.b])))
    groups.set(find(id), [...(groups.get(find(id)) ?? []), id]);
  const big = [...groups.values()].filter((g) => g.length >= RECURRING_MIN_TICKETS);
  if (!big.length) return [];
  const tickets = await db.ticket.findMany({
    where: { id: { in: big.flat() } },
    select: { id: true, type: true, number: true, title: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  return big
    .map((g) => {
      const list = tickets.filter((t) => g.includes(t.id));
      return {
        title: list[0]!.title,
        count: list.length,
        tickets: list.slice(0, 10).map((t) => ({ id: t.id, key: ticketKey(t), title: t.title })),
      };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
}

/** Pages cited by Ask and drafted fixes in the last 30 days that are past their review date. */
async function oftenCitedStalePages(now: Date): Promise<Digest["stalePages"]> {
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const rows = await db.$queryRaw<
    Array<{ id: string; title: string; slug: string; book_slug: string; review_due_at: Date; cites: number }>
  >`
    WITH cites AS (
      SELECT c->>'pageId' AS page_id
      FROM ask_questions q, jsonb_array_elements(q.citations) c
      WHERE q.created_at >= ${since} AND jsonb_typeof(q.citations) = 'array' AND c ? 'pageId'
      UNION ALL
      SELECT c->>'pageId'
      FROM ai_suggestions s, jsonb_array_elements(s.output->'citations') c
      WHERE s.created_at >= ${since} AND jsonb_typeof(s.output->'citations') = 'array' AND c ? 'pageId'
    )
    SELECT p.id, p.title, p.slug, b.slug AS book_slug, p.review_due_at, count(*)::int AS cites
    FROM cites
    JOIN pages p ON p.id::text = cites.page_id
    JOIN books b ON b.id = p.book_id
    WHERE p.deleted_at IS NULL AND b.deleted_at IS NULL AND p.review_due_at < ${now}
    GROUP BY p.id, p.title, p.slug, b.slug, p.review_due_at
    HAVING count(*) >= ${OFTEN_CITED_MIN}
    ORDER BY cites DESC, p.review_due_at ASC
    LIMIT 10`;
  return rows.map((r) => ({
    pageId: r.id,
    title: r.title,
    url: pageUrl(r.book_slug, r.slug),
    reviewDueAt: r.review_due_at,
    cites: r.cites,
  }));
}

export async function buildDigest(now = new Date()): Promise<Digest> {
  const from = new Date(now.getTime() - 7 * DAY_MS);
  const s = await loadAiSettings();
  const questions = await db.askQuestion.findMany({
    where: { createdAt: { gte: from }, OR: [{ lowConfidence: true }, { feedback: "NOT_HELPFUL" }] },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: { question: true, lowConfidence: true, feedback: true },
  });
  const [recurring, stalePages] = await Promise.all([
    recurringIncidents(s.models.embedding, now),
    oftenCitedStalePages(now),
  ]);
  return {
    from,
    to: now,
    questions: {
      notCovered: questions.filter((q) => q.lowConfidence).length,
      notHelpful: questions.filter((q) => q.feedback === "NOT_HELPFUL").length,
      groups: groupQuestions(questions)
        .map((g) => ({ title: g[0]!.question, count: g.length }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 8),
    },
    recurring,
    stalePages,
  };
}

/** The digest page, for Knowledge Managers. */
export async function getDigest(actor: Actor) {
  assertCan(actor, "ai.docGaps");
  return buildDigest();
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const day = (d: Date) => d.toISOString().slice(0, 10);

async function digestEmail(d: Digest) {
  const link = async (href: string, text: string) =>
    `<a href="${esc((await absoluteUrl(href)) ?? href)}">${esc(text)}</a>`;
  const parts: string[] = [];
  if (d.questions.groups.length) {
    parts.push(
      `<h3>Questions the docs didn't answer</h3><p>${d.questions.notCovered} not covered, ${d.questions.notHelpful} marked not helpful.</p><ul>${d.questions.groups
        .map((g) => `<li>${esc(g.title)}${g.count > 1 ? ` (${g.count} times)` : ""}</li>`)
        .join("")}</ul>`,
    );
  }
  if (d.recurring.length) {
    const items = await Promise.all(
      d.recurring.map(
        async (r) =>
          `<li>${esc(r.title)}: ${r.count} incidents (${(
            await Promise.all(r.tickets.slice(0, 5).map((t) => link(`/tickets/${t.key}`, t.key)))
          ).join(", ")})</li>`,
      ),
    );
    parts.push(`<h3>Recurring incidents without a problem record</h3><ul>${items.join("")}</ul>`);
  }
  if (d.stalePages.length) {
    const items = await Promise.all(
      d.stalePages.map(
        async (p) =>
          `<li>${await link(p.url, p.title)}: cited ${p.cites} times, review was due ${day(p.reviewDueAt)}</li>`,
      ),
    );
    parts.push(`<h3>Often-cited pages past their review date</h3><ul>${items.join("")}</ul>`);
  }
  return parts.join("");
}

/** Sends the digest to Knowledge Managers (weekly, from the worker). Nothing to report: nothing sent. */
export async function sendDigest(now = new Date()): Promise<{ sent: number; empty: boolean }> {
  const s = await loadAiSettings();
  if (!featureOn(s, "digest")) return { sent: 0, empty: true };
  const d = await buildDigest(now);
  if (digestIsEmpty(d)) {
    logger.info("weekly digest: nothing to report");
    return { sent: 0, empty: true };
  }
  const users = await db.user.findMany({
    where: { isActive: true, roles: { hasSome: rolesWith("ai.docGaps") } },
    select: { id: true },
  });
  const html = await digestEmail(d);
  const summary = [
    d.questions.groups.length &&
      `${d.questions.notCovered + d.questions.notHelpful} questions the docs didn't answer well`,
    d.recurring.length && `${d.recurring.length} recurring incident${d.recurring.length === 1 ? "" : "s"}`,
    d.stalePages.length && `${d.stalePages.length} often-cited page${d.stalePages.length === 1 ? "" : "s"} past review`,
  ]
    .filter(Boolean)
    .join(", ");
  const r = await mutate(systemActor(), async (tx) => {
    const res = await notify(tx, {
      userIds: users.map((u) => u.id),
      event: "ai.digest",
      title: `Docs digest for the week to ${day(now)}`,
      body: summary,
      link: "/reports/digest",
      email: { intro: `This week: ${summary}.`, html },
    });
    await audit(tx, {
      action: "ai.digest",
      entityType: "system",
      summary: `Weekly digest: ${summary}`,
      after: { recipients: res.userIds.length, emails: res.emails.length },
    });
    return res;
  });
  return { sent: new Set([...r.userIds, ...r.emails]).size, empty: false };
}
