/**
 * The AI evaluation from the command line (PLAN.md §12.1 J): the same run as Admin → AI →
 * Evaluation → Run, over the kept questions and tickets, with the models and keys in AI settings.
 *
 *   pnpm ai:eval                   # retrieval and Ask's citations
 *   pnpm ai:eval --no-ask          # retrieval only (no Claude spend)
 *   pnpm ai:eval --min-top5 0.85   # exit 1 below this share in the top 5
 *
 * In the container: docker compose exec web pnpm ai:eval (or the worker image).
 */
import "dotenv/config";
import { createCliRun, getEvalRunSummary, runEvaluation } from "@/features/ai/evaluation";
import { db } from "@/server/db";
import { isMainScript } from "./lib/is-main";

const pct = (v: unknown) => (v == null ? "—" : `${(Number(v) * 100).toFixed(1)}%`);

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const ask = !argv.includes("--no-ask");
  const i = argv.indexOf("--min-top5");
  const min = i >= 0 ? Number(argv[i + 1]) : null;
  const { id } = await createCliRun();
  process.stdout.write(`Evaluation ${id}: running${ask ? "" : " (retrieval only)"}…\n`);
  const run = await runEvaluation(id, { ask });
  if (!run) {
    const failed = await db.evalRun.findUnique({ where: { id } });
    process.stderr.write(`The evaluation failed: ${failed?.error ?? "unknown error"}\n`);
    return 1;
  }
  const s = await getEvalRunSummary(id);
  process.stdout.write(
    [
      `Questions: ${run.questions}   top 1: ${pct(run.hitAt1)}   top 5: ${pct(run.hitAt5)}   Ask cites it: ${pct(run.citedRight)}`,
      `Tickets:   ${run.tickets}   right page in the top 5: ${pct(run.ticketHitAt5)}`,
      `Cost: $${Number(run.costUsd).toFixed(4)}   models: ${Object.values(run.models as object).join(", ")}`,
      ...(s.missed.length ? ["", "Not in the top 5:", ...s.missed.map((m) => `  - ${m}`)] : []),
      "",
    ].join("\n"),
  );
  if (min !== null && Number(run.hitAt5 ?? 0) < min) {
    process.stderr.write(`Top 5 is below ${pct(min)}.\n`);
    return 1;
  }
  return 0;
}

if (isMainScript("ai-eval")) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`${(err as Error).message}\n`);
      process.exit(1);
    },
  );
}
