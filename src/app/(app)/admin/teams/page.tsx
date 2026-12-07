import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TeamsAdmin } from "@/features/integrations/teams/components/teams-admin";
import { getTeamsAdminView } from "@/features/integrations/teams/service";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Teams" };

/** Admin → Teams (PLAN.md §13.2). */
export default async function TeamsAdminPage() {
  const actor = await requireActor();
  if (!can(actor, "teams.configure")) notFound();
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Microsoft Teams</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          IT Hub&apos;s app in Teams: a bot people message to get help and follow their tickets, approval cards for
          approvers, posts in IT&apos;s channel, and a tab with the portal.
        </p>
      </div>
      <TeamsAdmin view={await getTeamsAdminView(actor)} />
    </section>
  );
}
