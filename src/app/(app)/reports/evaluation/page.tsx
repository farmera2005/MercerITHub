import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EvaluationScreen } from "@/features/ai/components/evaluation-screen";
import { getEvaluation } from "@/features/ai/evaluation";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "AI evaluation" };

/**
 * The AI evaluation (PLAN.md §12.1 J, decision 39), for Knowledge Managers and Admins. It sits
 * with the docs reports so Knowledge Managers, who don't use the Admin area, can reach it.
 */
export default async function EvaluationPage() {
  const actor = await requireActor();
  if (!can(actor, "ai.evaluation")) notFound();
  const view = await getEvaluation(actor);
  return (
    <main className="mx-auto grid w-full max-w-5xl gap-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">AI evaluation</h1>
        <p className="text-muted-foreground mt-1 max-w-3xl text-sm">
          How well search and Ask find the right page, measured on your own questions and past tickets. Each question
          and ticket names the page that answers it; a run checks whether that page comes first, is in the top 5, and is
          what Ask cites.
        </p>
      </div>
      <EvaluationScreen view={view} />
    </main>
  );
}
