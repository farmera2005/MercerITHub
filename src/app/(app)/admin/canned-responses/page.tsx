import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CannedResponsesEditor } from "@/features/tickets/components/admin/canned-responses-editor";
import { MacroAction } from "@/features/tickets/schemas";
import { listAssignmentGroups, listCannedResponses } from "@/features/tickets/service/config";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Canned responses" };

export default async function CannedResponsesPage() {
  const actor = await requireActor();
  if (!can(actor, "servicedesk.configure")) notFound();
  const [responses, groups] = await Promise.all([listCannedResponses(actor), listAssignmentGroups()]);
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Canned responses</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Ready-made replies agents insert with a click or a shortcut. A macro also changes the ticket, e.g. sets it to
          Pending. Shared ones are for every agent; agents can also keep their own.
        </p>
      </div>
      <CannedResponsesEditor
        canShare
        groups={groups.filter((g) => g.isActive).map((g) => ({ id: g.id, name: g.name }))}
        responses={responses.map((r) => ({
          id: r.id,
          title: r.title,
          bodyHtml: r.bodyHtml,
          shortcut: r.shortcut,
          isShared: r.isShared,
          owner: r.owner,
          group: r.group,
          usageCount: r.usageCount,
          actions: MacroAction.array()
            .catch([])
            .parse(r.actions ?? []),
        }))}
      />
    </section>
  );
}
