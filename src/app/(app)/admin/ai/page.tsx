import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AiSetupForm } from "@/features/admin/components/ai-setup-form";
import { getAiSetup } from "@/features/ai/setup";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "AI" };

/** Admin → AI (PLAN.md §12.2): keys, the check, the switch, features, models, prices, budget. */
export default async function AiAdminPage() {
  const actor = await requireActor();
  if (!can(actor, "ai.configure")) notFound();
  const view = await getAiSetup();
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">AI</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Claude answers IT staff&apos;s questions from the docs, with citations, and suggests how to handle tickets. It
          never changes anything itself: every suggestion is applied by a person.
        </p>
      </div>
      <AiSetupForm key={`${view.anthropicKeySet}|${view.voyageKeySet}|${view.enabled}`} view={view} />
    </div>
  );
}
