import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BreakGlassAddresses } from "@/features/admin/components/breakglass-addresses";
import { SettingsForm } from "@/features/admin/components/settings-form";
import { getGeneralSettings } from "@/features/admin/setup";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Settings and alerts</h1>
      </div>
      <SettingsForm values={await getGeneralSettings()} />
      <BreakGlassAddresses />
    </section>
  );
}
