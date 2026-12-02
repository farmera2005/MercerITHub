import "server-only";
import type { Actor } from "@/server/actor";
import { assertCan } from "@/server/authz";
import { db } from "@/server/db";

/**
 * The Doc gaps report (PLAN.md §12.2): questions Ask couldn't answer from the docs, and answers
 * marked not helpful, grouped by the words they share, so Knowledge Managers see what to write.
 */

const STOP = new Set(
  "a an the and or of to in on for with is are was be by at as it this that from how do does i my our your we you can not no what when where which who why will should could would there their".split(
    " ",
  ),
);
const wordsOf = (t: string) =>
  new Set((t.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).filter((w) => !STOP.has(w)).map((w) => w.replace(/s$/, "")));

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

export interface DocGap {
  /** The newest question in the group. */
  title: string;
  count: number;
  notCovered: number;
  notHelpful: number;
  latest: Date;
  questions: Array<{ id: string; question: string; by: string; at: Date }>;
}

/** Groups questions whose words overlap enough; newest groups first. Pure. */
export function groupQuestions<T extends { question: string }>(rows: T[], threshold = 0.4): T[][] {
  const groups: Array<{ words: Set<string>; rows: T[] }> = [];
  for (const r of rows) {
    const w = wordsOf(r.question);
    const g = groups.find((x) => jaccard(x.words, w) >= threshold);
    if (g) g.rows.push(r);
    else groups.push({ words: w, rows: [r] });
  }
  return groups.map((g) => g.rows);
}

export async function docGaps(actor: Actor, days = 90): Promise<DocGap[]> {
  assertCan(actor, "ai.docGaps");
  const rows = await db.askQuestion.findMany({
    where: {
      createdAt: { gte: new Date(Date.now() - days * 86_400_000) },
      OR: [{ lowConfidence: true }, { feedback: "NOT_HELPFUL" }],
    },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: {
      id: true,
      question: true,
      lowConfidence: true,
      feedback: true,
      createdAt: true,
      user: { select: { name: true } },
    },
  });
  return groupQuestions(rows)
    .map((g) => ({
      title: g[0]!.question,
      count: g.length,
      notCovered: g.filter((r) => r.lowConfidence).length,
      notHelpful: g.filter((r) => r.feedback === "NOT_HELPFUL").length,
      latest: g[0]!.createdAt,
      questions: g.slice(0, 5).map((r) => ({ id: r.id, question: r.question, by: r.user.name, at: r.createdAt })),
    }))
    .sort((a, b) => b.count - a.count || b.latest.getTime() - a.latest.getTime());
}
