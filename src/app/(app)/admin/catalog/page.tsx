import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CatalogIcon } from "@/features/tickets/components/catalog-icon";
import { listCatalog } from "@/features/tickets/service/catalog";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Catalog" };

/** Admin → Catalog: what people can request (PLAN.md §10.2, proposal I). */
export default async function CatalogAdminPage() {
  const actor = await requireActor();
  if (!can(actor, "catalog.manage")) notFound();
  const items = await listCatalog();
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Catalog</h1>
          <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
            What people can request in Get help: each item has a form, who approves it, and the checklist IT works
            through once it&apos;s approved.
          </p>
        </div>
        <Button asChild>
          <Link href="/admin/catalog/new">
            <Plus aria-hidden /> Add an item
          </Link>
        </Button>
      </div>
      <ul className="grid gap-2" data-testid="catalog-items">
        {items.map((i) => (
          <li key={i.id}>
            <Link
              href={`/admin/catalog/${i.id}`}
              className="hover:bg-accent/50 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3"
            >
              <CatalogIcon name={i.icon} className="text-primary size-5 shrink-0" />
              <span className="font-medium">{i.name}</span>
              {!i.isActive && <span className="bg-muted rounded px-1.5 text-xs">Off</span>}
              <span className="text-muted-foreground ml-auto text-xs">
                {i._count.fields} questions ·{" "}
                {i._count.approvalSteps ? `${i._count.approvalSteps} approval` : "no approval"} ·{" "}
                {i._count.taskTemplates} tasks · requested {i._count.tickets}×
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
