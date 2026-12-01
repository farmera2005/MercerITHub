import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CatalogEditor, type CatalogItemState } from "@/features/tickets/components/admin/catalog-editor";
import { fieldDefs, getCatalogItem } from "@/features/tickets/service/catalog";
import {
  listAssignmentGroups,
  listCategoryTree,
  listOtherGroups,
  listServices,
} from "@/features/tickets/service/config";
import { db } from "@/server/db";
import { can } from "@/server/authz";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Catalog item" };

const BLANK: CatalogItemState = {
  slug: "",
  name: "",
  description: "",
  icon: "clipboard-list",
  serviceId: "",
  categoryId: "",
  defaultGroupId: "",
  defaultUrgency: "MEDIUM",
  isActive: true,
  sortOrder: 100,
  fields: [],
  approvals: [{ source: "MANAGER", user: null, groupId: "" }],
  tasks: [],
  tickets: 0,
};

async function load(id: string): Promise<CatalogItemState> {
  if (id === "new") return BLANK;
  let item;
  try {
    item = await getCatalogItem(id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const named = item.approvalSteps.flatMap((a) => (a.userId ? [a.userId] : []));
  const people = named.length
    ? await db.user.findMany({ where: { id: { in: named } }, select: { id: true, name: true, email: true } })
    : [];
  return {
    id: item.id,
    slug: item.slug,
    name: item.name,
    description: item.description ?? "",
    icon: item.icon ?? "clipboard-list",
    serviceId: item.serviceId ?? "",
    categoryId: item.categoryId ?? "",
    defaultGroupId: item.defaultGroupId ?? "",
    defaultUrgency: item.defaultUrgency,
    isActive: item.isActive,
    sortOrder: item.sortOrder,
    fields: fieldDefs(item),
    approvals: item.approvalSteps.map((a) => ({
      source: a.source,
      user: people.find((p) => p.id === a.userId) ?? null,
      groupId: a.groupId ?? "",
    })),
    tasks: item.taskTemplates.map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description ?? "",
      assignmentGroupId: t.assignmentGroupId ?? "",
      condition: (t.condition as CatalogItemState["tasks"][number]["condition"]) ?? null,
    })),
    tickets: await db.ticket.count({ where: { catalogItemId: item.id } }),
  };
}

export default async function CatalogItemPage({ params }: PageProps<"/admin/catalog/[id]">) {
  const actor = await requireActor();
  if (!can(actor, "catalog.manage")) notFound();
  const initial = await load((await params).id);
  const [services, categories, groups, others] = await Promise.all([
    listServices(),
    listCategoryTree(),
    listAssignmentGroups(),
    listOtherGroups(),
  ]);
  const assignable = groups.filter((g) => g.isActive).map((g) => ({ id: g.id, name: g.name }));
  return (
    <div className="grid gap-6">
      <div>
        <div className="text-muted-foreground text-sm">
          <Link href="/admin/catalog" className="hover:underline">
            Catalog
          </Link>{" "}
          ›
        </div>
        <h1 className="text-xl font-semibold">{initial.id ? initial.name : "A new catalog item"}</h1>
      </div>
      <CatalogEditor
        key={initial.id ?? "new"}
        initial={initial}
        services={services
          .filter((s) => s.isActive || s.id === initial.serviceId)
          .map((s) => ({ id: s.id, name: s.name }))}
        categories={categories
          .filter((c) => c.isActive || c.id === initial.categoryId)
          .map((c) => ({ id: c.id, name: c.name }))}
        groups={assignable}
        approverGroups={[...assignable, ...others.map((g) => ({ id: g.id, name: g.name }))].sort((a, b) =>
          a.name.localeCompare(b.name),
        )}
      />
    </div>
  );
}
