import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChangeForm } from "@/features/tickets/components/change-form";
import { changeFormOptions } from "@/features/tickets/service/change-config";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "New change" };

/** A new change (PLAN.md §13.1 H): Normal, Emergency, or Standard from a template (`?template=`). */
export default async function NewChangePage({ searchParams }: PageProps<"/changes/new">) {
  const actor = await requireActor();
  if (!can(actor, "tickets.work")) notFound();
  const [o, sp] = await Promise.all([changeFormOptions(), searchParams]);
  const template = o.templates.find((t) => t.id === sp.template);
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <div className="text-muted-foreground text-sm">
        <Link href="/changes" className="hover:underline">
          Changes
        </Link>{" "}
        › New
      </div>
      <h1 className="text-xl font-semibold">New change</h1>
      <ChangeForm
        o={o}
        initial={{
          changeType: template ? "STANDARD" : "NORMAL",
          templateId: template?.id ?? null,
          title: template ? template.defaults.title || template.name : "",
          reason: template?.defaults.reason ?? "",
          riskAnswers: {},
          impact: template?.defaults.impact ?? "",
          implementationPlan: template?.defaults.implementationPlan ?? "",
          testPlan: template?.defaults.testPlan ?? "",
          backoutPlan: template?.defaults.backoutPlan ?? "",
          plannedStart: "",
          plannedEnd: "",
          serviceIds: template?.defaults.serviceIds ?? [],
          siteIds: [],
          assigneeId: null,
          assignmentGroupId: null,
        }}
      />
    </main>
  );
}
