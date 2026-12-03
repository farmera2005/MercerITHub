import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TunnelForm } from "@/features/admin/components/tunnel-form";
import { getTunnelSetup } from "@/features/admin/tunnel";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Remote access" };

export default async function RemoteAccessPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Remote access</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Reach IT Hub from anywhere, without a VPN, through a Cloudflare Tunnel. Cloudflare Access makes people sign in
          before anything reaches IT Hub, and IT Hub checks that sign-in on every request. You set up the tunnel in the
          Cloudflare dashboard; IT Hub runs the connector. Nothing is opened in your firewall.
        </p>
      </div>
      <TunnelForm view={await getTunnelSetup()} />
    </section>
  );
}
