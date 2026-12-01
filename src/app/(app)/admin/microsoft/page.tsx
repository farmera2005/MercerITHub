import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MicrosoftSignInForm } from "@/features/admin/components/microsoft-sign-in-form";
import { getEntraSetup } from "@/features/admin/entra-setup";
import { can } from "@/server/authz";
import { config } from "@/server/config";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Microsoft sign-in" };

export default async function MicrosoftSignInPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  const view = await getEntraSetup();
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Microsoft sign-in</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          The Entra ID app registration everyone signs in with. Roles come from its app roles; the nightly directory
          sync uses the same registration.
        </p>
      </div>
      <MicrosoftSignInForm view={view} signInUrl={new URL("/sign-in", config().APP_URL).href} />
    </section>
  );
}
