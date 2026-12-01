import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteForm } from "@/features/admin/components/site-form";
import { getSiteSetup } from "@/features/admin/site-setup";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Address and HTTPS" };

export default async function AddressPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Address and HTTPS</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          The name people use for IT Hub and where its HTTPS certificate comes from. Caddy, in front of IT Hub, follows
          these settings.
        </p>
      </div>
      <SiteForm view={await getSiteSetup()} />
    </section>
  );
}
