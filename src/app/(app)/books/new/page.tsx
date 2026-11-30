import type { Metadata } from "next";
import { createBookAction } from "@/features/docs/actions";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { EntityForm } from "@/features/docs/components/entity-form";
import { listShelves } from "@/features/docs/service/tree";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "New book" };

export default async function NewBookPage({ searchParams }: PageProps<"/books/new">) {
  const actor = await requireActor();
  const { shelf } = await searchParams;
  const shelves = [];
  for (const s of await listShelves(actor)) {
    if (await can(actor, "create", { type: "SHELF", id: s.id })) shelves.push({ id: s.id, name: s.name });
  }
  async function submit(v: { name: string; description?: string; shelfIds?: string[] }) {
    "use server";
    return createBookAction({ name: v.name, description: v.description, shelfIds: v.shelfIds ?? [] });
  }
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <Breadcrumbs items={[{ label: "Shelves", href: "/shelves" }, { label: "New book" }]} />
      <h1 className="text-xl font-semibold">New book</h1>
      <EntityForm
        submit={submit}
        withDescription
        shelves={shelves}
        initial={{ shelfIds: typeof shelf === "string" ? [shelf] : [] }}
        submitLabel="Create book"
      />
    </main>
  );
}
