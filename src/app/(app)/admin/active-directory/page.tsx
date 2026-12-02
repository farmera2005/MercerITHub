import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AdSetupForm } from "@/features/admin/components/ad-setup-form";
import { getAdSetup } from "@/features/integrations/ad/setup";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Active Directory" };

/** Admin → Active Directory: sign-in with network accounts, roles and the directory (decision 34). */
export default async function ActiveDirectoryPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  const view = await getAdSetup();
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Active Directory</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Sign-in with network accounts over LDAPS, roles from AD groups, and the directory (people, managers, offices)
          from AD. &ldquo;Sign in with Microsoft&rdquo; stays available.
        </p>
      </div>
      <AdSetupForm key={`${view.urls.join()}|${view.baseDn}|${view.bindDn}|${view.enabled}`} view={view} />
    </div>
  );
}
