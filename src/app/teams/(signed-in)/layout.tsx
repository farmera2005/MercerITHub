import { Siren } from "lucide-react";
import { TabNav } from "@/features/integrations/teams/components/tab-nav";
import { PortalSurfaceProvider } from "@/features/tickets/components/portal-links";
import { openMajorIncidents } from "@/features/tickets/service/queries";
import { requireTeamsActor } from "@/server/session";
import { linkUrl } from "@/server/site";

/**
 * The Teams tab (PLAN.md §13.2 "The tab"): the portal inside Teams, signed in with Teams single
 * sign-on and showing what the person sees as a requester. Links stay inside /teams; "Open in
 * browser" goes to the full site.
 */
export default async function TeamsTabLayout({ children }: LayoutProps<"/teams">) {
  const actor = await requireTeamsActor();
  const [majors, base] = await Promise.all([openMajorIncidents(), linkUrl()]);
  return (
    <PortalSurfaceProvider surface="teams">
      <div className="min-h-dvh">
        <TabNav name={actor.displayName} browserBase={base ?? ""} />
        {majors.length > 0 && (
          <div className="bg-danger text-white" role="alert" data-testid="major-incident-banner">
            <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
              <Siren className="size-4 shrink-0" aria-hidden />
              <span className="font-semibold">Major incident:</span>
              {majors.map((m) => (
                <span key={m.id}>{m.title}</span>
              ))}
              <span className="opacity-90">IT is working on it. No need to report it again.</span>
            </div>
          </div>
        )}
        {children}
      </div>
    </PortalSurfaceProvider>
  );
}
