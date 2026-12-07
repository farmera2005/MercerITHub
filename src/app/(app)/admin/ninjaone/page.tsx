import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { NinjaOneForm } from "@/features/integrations/ninjaone/components/ninjaone-form";
import { getNinjaOneSetup } from "@/features/integrations/ninjaone/service";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "NinjaOne" };

export default async function NinjaOnePage() {
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">NinjaOne tickets</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Brings tickets over from NinjaOne through its API: the history first, then new and changed tickets every few
          minutes until you switch over. Nothing is ever changed in NinjaOne.
        </p>
      </div>
      <NinjaOneForm view={await getNinjaOneSetup(actor)} canImport={can(actor, "admin.imports")} />
    </section>
  );
}
