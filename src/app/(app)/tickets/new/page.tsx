import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TicketForm } from "@/features/tickets/components/ticket-form";
import { listAgents, listAssignmentGroups, listCategoryTree, listServices } from "@/features/tickets/service/config";
import { listSites } from "@/features/admin/sites";
import { can } from "@/server/authz";
import { getSetting } from "@/server/settings";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "New ticket" };

/** Quick-create for IT: a call or a walk-up, logged in one go (PLAN.md §10.2). */
export default async function NewTicketPage() {
  const actor = await requireActor();
  if (!can(actor, "tickets.work")) notFound();
  const [sites, services, categories, groups, agents, codes] = await Promise.all([
    listSites(),
    listServices(),
    listCategoryTree(),
    listAssignmentGroups(),
    listAgents(),
    getSetting("tickets.resolutionCodes"),
  ]);
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <h1 className="text-xl font-semibold">New ticket</h1>
      <TicketForm
        mode="agent"
        o={{
          sites: sites.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name })),
          services: services.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name })),
          categories: categories
            .filter((c) => c.isActive)
            .map((c) => ({
              id: c.id,
              name: c.name,
              children: c.children.filter((x) => x.isActive).map((x) => ({ id: x.id, name: x.name })),
            })),
          groups: groups.filter((g) => g.isActive).map((g) => ({ id: g.id, name: g.name })),
          agents,
          resolutionCodes: codes,
        }}
      />
    </main>
  );
}
