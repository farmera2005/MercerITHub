import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SitesEditor } from "@/features/admin/components/sites-editor";
import { listDivisions, listSiteRows, unmappedOfficeLocations } from "@/features/admin/sites";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Sites" };

export default async function SitesPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  const [sites, divisions, unmapped] = await Promise.all([listSiteRows(), listDivisions(), unmappedOfficeLocations()]);
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Sites</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Locations people work at. Each person&apos;s site comes from their Office location in Entra ID.
        </p>
      </div>
      <SitesEditor sites={sites} divisions={divisions} unmapped={unmapped} />
    </section>
  );
}
