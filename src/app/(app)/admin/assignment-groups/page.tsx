import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GroupsEditor } from "@/features/tickets/components/admin/groups-editor";
import { listAgents, listAssignmentGroups, listOtherGroups } from "@/features/tickets/service/config";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Assignment groups" };

export default async function AssignmentGroupsPage() {
  const actor = await requireActor();
  if (!can(actor, "servicedesk.configure")) notFound();
  const [groups, agents, others] = await Promise.all([listAssignmentGroups(), listAgents(), listOtherGroups()]);
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Assignment groups</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Teams that work tickets. Each has its own queue; its team lead hears about SLA breaches.
        </p>
      </div>
      <GroupsEditor
        agents={agents}
        otherGroups={others}
        groups={groups.map((g) => ({
          id: g.id,
          name: g.name,
          description: g.description,
          source: g.source,
          email: g.email,
          isActive: g.isActive,
          teamLead: g.teamLead,
          members: g.members.map((m) => m.user),
          tickets: g._count.tickets,
        }))}
      />
    </section>
  );
}
