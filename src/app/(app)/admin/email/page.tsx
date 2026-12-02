import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { EmailSetupForm } from "@/features/tickets/components/admin/email-setup-form";
import { getEmailSetup } from "@/features/tickets/email/setup";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Email" };

/** Admin → Email: the help desk mailbox (PLAN.md §10.1 proposals A and B). */
export default async function EmailAdminPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  const view = await getEmailSetup(await headers());
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Email</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Emails to the help desk mailbox become tickets, and replies thread onto them; agents&apos; replies and
          notifications go out from the same mailbox.
        </p>
      </div>
      <EmailSetupForm key={`${view.mailbox}|${view.companyDomains.join(",")}|${view.connection}`} view={view} />
    </div>
  );
}
