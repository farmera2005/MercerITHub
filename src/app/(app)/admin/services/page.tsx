import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CategoriesEditor, ServicesEditor } from "@/features/tickets/components/admin/services-editor";
import { listAssignmentGroups, listCategoryTree, listServices } from "@/features/tickets/service/config";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Services and categories" };

export default async function ServicesPage() {
  const actor = await requireActor();
  if (!can(actor, "servicedesk.configure")) notFound();
  const [services, categories, groups] = await Promise.all([
    listServices(),
    listCategoryTree(),
    listAssignmentGroups(),
  ]);
  const groupRefs = groups.filter((g) => g.isActive).map((g) => ({ id: g.id, name: g.name }));
  return (
    <div className="grid gap-10">
      <div>
        <h1 className="text-xl font-semibold">Services and categories</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          What tickets are about. Turning one off hides it from new tickets; old tickets keep it.
        </p>
      </div>
      <ServicesEditor
        groups={groupRefs}
        services={services.map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description,
          ownerGroup: s.ownerGroup,
          isHarvestCritical: s.isHarvestCritical,
          isSiteSystem: s.isSiteSystem,
          isActive: s.isActive,
          tickets: s._count.tickets,
        }))}
      />
      <CategoriesEditor
        groups={groupRefs}
        categories={categories.map((c) => ({
          id: c.id,
          name: c.name,
          isActive: c.isActive,
          appliesTo: c.appliesTo.filter((t) => t === "INCIDENT" || t === "SERVICE_REQUEST"),
          defaultGroup: c.defaultGroup,
          children: c.children.map((x) => ({
            id: x.id,
            name: x.name,
            isActive: x.isActive,
            appliesTo: x.appliesTo.filter((t) => t === "INCIDENT" || t === "SERVICE_REQUEST"),
            defaultGroup: x.defaultGroup,
          })),
        }))}
      />
    </div>
  );
}
