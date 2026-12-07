import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChangeForm } from "@/features/tickets/components/change-form";
import { pickedFrom, toLocalInput } from "@/features/tickets/change-rules";
import { changeFormOptions } from "@/features/tickets/service/change-config";
import { getChangeView } from "@/features/tickets/service/changes";
import { getTicketDetail } from "@/features/tickets/service/queries";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

export async function generateMetadata({ params }: PageProps<"/changes/[key]/edit">): Promise<Metadata> {
  return { title: `Edit ${decodeURIComponent((await params).key)}` };
}

/** A change's form, while it's in Draft or Assessment. */
export default async function EditChangePage({ params }: PageProps<"/changes/[key]/edit">) {
  const actor = await requireActor();
  if (!can(actor, "tickets.work")) notFound();
  const key = decodeURIComponent((await params).key);
  let t;
  try {
    t = await getTicketDetail(actor, key);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  if (t.type !== "CHANGE") notFound();
  const [o, view, d] = await Promise.all([
    changeFormOptions(),
    getChangeView(db, t.id),
    db.changeDetails.findUniqueOrThrow({ where: { ticketId: t.id } }),
  ]);
  if (!view.editable || !t.canUpdate) redirect(`/tickets/${t.key}`);
  // A template turned off since keeps showing for the change made from it.
  if (view.template && !o.templates.some((x) => x.id === view.template!.id)) {
    o.templates.push({
      id: view.template.id,
      name: view.template.name,
      description: null,
      defaults: {
        title: "",
        reason: "",
        impact: "",
        implementationPlan: "",
        testPlan: "",
        backoutPlan: "",
        serviceIds: [],
        tasks: [],
      },
    });
  }
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <div className="text-muted-foreground text-sm">
        <Link href={`/tickets/${t.key}`} className="font-mono hover:underline">
          {t.key}
        </Link>{" "}
        › Edit
      </div>
      <h1 className="text-xl font-semibold">Edit {t.key}</h1>
      <ChangeForm
        o={o}
        initial={{
          id: t.id,
          changeType: view.changeType,
          templateId: view.template?.id ?? null,
          title: t.title,
          reason: view.reason,
          riskAnswers: pickedFrom(d.riskAnswers),
          impact: view.impact ?? "",
          implementationPlan: view.implementationPlan ?? "",
          testPlan: view.testPlan ?? "",
          backoutPlan: view.backoutPlan ?? "",
          plannedStart: toLocalInput(view.plannedStart, o.timezone),
          plannedEnd: toLocalInput(view.plannedEnd, o.timezone),
          serviceIds: view.services.map((s) => s.id),
          siteIds: view.sites.map((s) => s.id),
          assigneeId: t.assigneeId,
          assignmentGroupId: t.assignmentGroupId,
        }}
      />
    </main>
  );
}
