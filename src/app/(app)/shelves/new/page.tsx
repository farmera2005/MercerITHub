import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createShelfAction } from "@/features/docs/actions";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EntityForm } from "@/features/docs/components/entity-form";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "New shelf" };

export default async function NewShelfPage() {
  const actor = await requireActor();
  if (!can(actor, "docs.manageShelves")) notFound();
  async function submit(v: { name: string; description?: string }) {
    "use server";
    return createShelfAction({ name: v.name, description: v.description });
  }
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <Breadcrumbs items={[{ label: "Shelves", href: "/shelves" }, { label: "New shelf" }]} />
      <h1 className="text-xl font-semibold">New shelf</h1>
      <EntityForm submit={submit} withDescription submitLabel="Create shelf" />
    </main>
  );
}
