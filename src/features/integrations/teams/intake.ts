import "server-only";
import { z } from "zod";
import { TEAMS_INTAKE_PROMPT } from "@/features/ai/prompts/teams";
import { claudeStructured } from "@/features/ai/provider";
import { featureOn, loadAiSettings } from "@/features/ai/settings";
import { SearchInput } from "@/features/docs/search/parse";
import { searchDocs } from "@/features/docs/search/service";
import { LEVELS } from "@/features/tickets/schemas";
import { FINAL, ticketKey } from "@/features/tickets/state-machines";
import type { Actor } from "@/server/actor";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import type { IntakeView } from "./cards";
import { browserUrl } from "./ticket-view";

/**
 * A new ticket from a Teams message (PLAN.md §13.1 D): up to three Employee Help articles that
 * match (searched as the person, so only what they may read), and the ticket for them to check:
 * Claude's title, category and urgency when AI is on, else the first line and Medium.
 */

/** How long the bot waits for Claude before using the plain suggestion. */
const SUGGEST_TIMEOUT_MS = 8_000;
const MAX_TEXT = 4000;

/** Words worth searching on: an "any of these words" query when the whole message finds nothing. */
export function searchTerms(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]{2,}/gu) ?? [];
  return [...new Set(words.map((w) => w.replace(/'s$/, "")))].slice(0, 10);
}

export async function helpArticles(actor: Actor, query: string): Promise<IntakeView["articles"]> {
  if (query.length < 3) return [];
  const run = (q: string) => searchDocs(actor, SearchInput.parse({ q, type: "page" }), { pageSize: 5 });
  try {
    let r = await run(query);
    const terms = searchTerms(query);
    if (!r.results.length && terms.length > 1) r = await run(terms.join(" or "));
    return Promise.all(
      r.results
        .filter((x) => x.type === "page" && !x.isSensitive)
        .slice(0, 3)
        .map(async (x) => ({
          pageId: x.id,
          title: x.title,
          url: await browserUrl(x.url),
          snippet: x.snippet.map((s) => s.text).join("") || undefined,
        })),
    );
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "Teams: help article search failed");
    return [];
  }
}

/** Incident categories as the card offers them: "Hardware", "Hardware > Printer"… */
export async function categoryChoices(): Promise<Array<{ value: string; title: string }>> {
  const cats = await db.category.findMany({
    where: { isActive: true, appliesTo: { has: "INCIDENT" } },
    select: { id: true, name: true, parentId: true, parent: { select: { name: true, isActive: true } } },
  });
  return cats
    .filter((c) => !c.parentId || c.parent?.isActive)
    .map((c) => ({
      value: c.parentId ? `${c.parentId}/${c.id}` : c.id,
      title: c.parent ? `${c.parent.name} > ${c.name}` : c.name,
    }))
    .sort((a, b) => a.title.localeCompare(b.title))
    .slice(0, 100);
}

/** "category/subcategory" from the card, as the ticket's fields. */
export function categoryFields(value: string | undefined): { categoryId?: string; subcategoryId?: string } {
  const [categoryId, subcategoryId] = (value ?? "").split("/");
  const id = z.uuid();
  return {
    categoryId: id.safeParse(categoryId).success ? categoryId : undefined,
    subcategoryId: id.safeParse(subcategoryId).success ? subcategoryId : undefined,
  };
}

/** The title without Claude: the first line, cut at a word. */
export function plainTitle(text: string, hasFiles: boolean): string {
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  if (line.length < 3) return hasFiles ? "Screenshot from Teams" : "Help needed";
  if (line.length <= 80) return line;
  const cut = line.slice(0, 80);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).trimEnd()}…`;
}

async function suggest(
  actor: Actor,
  text: string,
  categories: Array<{ value: string; title: string }>,
): Promise<{ title: string; category: string; urgency: (typeof LEVELS)[number] } | null> {
  const s = await loadAiSettings();
  if (!featureOn(s, "teamsIntake") || text.trim().length < 3) return null;
  const labels = categories.map((c) => c.title);
  const schema = z.object({
    title: z.string().max(120),
    category: labels.length ? z.enum(labels as [string, ...string[]]).nullable() : z.null(),
    urgency: z.enum(LEVELS),
  });
  const call = claudeStructured({
    ctx: { feature: "TEAMS_INTAKE", userId: actor.userId },
    role: "fast",
    prompt: TEAMS_INTAKE_PROMPT,
    effort: "low",
    maxTokens: 400,
    schema,
    messages: [
      {
        role: "user",
        content: `<message>\n${text.replace(/</g, "‹").replace(/>/g, "›")}\n</message>\n\nCategories:\n${labels.map((l) => `- ${l}`).join("\n") || "(none)"}`,
      },
    ],
  }).then(
    (r) => r.output,
    (err: unknown) => {
      logger.warn({ err: (err as Error).message }, "Teams: the new-ticket suggestion failed; using the plain one");
      return null;
    },
  );
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), SUGGEST_TIMEOUT_MS).unref());
  const out = await Promise.race([call, timeout]);
  if (!out) return null;
  const title = out.title.replace(/\s+/g, " ").trim();
  return {
    title: title.length >= 3 ? title.slice(0, 200) : "",
    category: categories.find((c) => c.title === out.category)?.value ?? "",
    urgency: out.urgency,
  };
}

/** Their tickets that are still going (or resolved, waiting for them), newest first. */
export async function openTicketsOf(userId: string, take = 3) {
  const rows = await db.ticket.findMany({
    where: {
      deletedAt: null,
      type: { in: ["INCIDENT", "SERVICE_REQUEST"] },
      status: { notIn: [...FINAL] },
      OR: [{ requesterId: userId }, { onBehalfOfId: userId }],
    },
    orderBy: { updatedAt: "desc" },
    take,
    select: { id: true, type: true, number: true, title: true, status: true, pendingReason: true },
  });
  return rows.map((t) => ({ ...t, key: ticketKey(t) }));
}

export async function buildIntake(
  actor: Actor,
  raw: { text: string; files: Array<{ id: string; name: string }> },
): Promise<IntakeView> {
  const text = raw.text.trim().slice(0, MAX_TEXT);
  const query = text.replace(/\s+/g, " ").slice(0, 200);
  const categories = await categoryChoices();
  const [articles, suggestion, open] = await Promise.all([
    helpArticles(actor, query),
    suggest(actor, text, categories),
    openTicketsOf(actor.userId),
  ]);
  return {
    text,
    query,
    articles,
    title: suggestion?.title || plainTitle(text, raw.files.length > 0),
    category: suggestion?.category ?? "",
    categories,
    urgency: suggestion?.urgency ?? "MEDIUM",
    suggested: !!suggestion,
    files: raw.files,
    openTickets: open.map((t) => ({ id: t.id, key: t.key, title: t.title })),
  };
}
