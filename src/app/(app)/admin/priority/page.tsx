import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PriorityMatrixForm } from "@/features/tickets/components/admin/priority-matrix-form";
import { getPriorityMatrix } from "@/features/tickets/service/config";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Priority matrix" };

export default async function PriorityPage() {
  const actor = await requireActor();
  if (!can(actor, "servicedesk.configure")) notFound();
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Priority matrix</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          A ticket&apos;s priority comes from its impact and urgency. The requester picks the urgency; an agent confirms
          the impact. The priority decides the SLA.
        </p>
      </div>
      <PriorityMatrixForm matrix={await getPriorityMatrix()} />
    </section>
  );
}
