import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PermissionsScreen } from "@/features/docs/components/permissions-screen";
import { getShelf } from "@/features/docs/service/tree";
import { shelfUrl } from "@/features/docs/urls";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Shelf permissions" };

export default async function ShelfPermissionsPage({ params }: PageProps<"/shelves/[shelf]/permissions">) {
  const actor = await requireActor();
  const data = await getShelf(actor, (await params).shelf);
  if (!data) notFound();
  return (
    <PermissionsScreen
      actor={actor}
      entity={{ type: "SHELF", id: data.shelf.id }}
      title={data.shelf.name}
      crumbs={[
        { label: "Shelves", href: "/shelves" },
        { label: data.shelf.name, href: shelfUrl(data.shelf.slug) },
      ]}
    />
  );
}
