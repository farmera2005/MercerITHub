import Link from "next/link";
import { Siren } from "lucide-react";
import { AppHeader } from "@/components/shell/app-header";
import { myPendingApprovals } from "@/features/tickets/service/catalog";
import { mayViewCalendar } from "@/features/tickets/service/change-config";
import { unreadNotifications } from "@/features/tickets/service/notifications";
import { openMajorIncidents } from "@/features/tickets/service/queries";
import { config } from "@/server/config";
import { requireActor } from "@/server/session";
import { reviewQueue } from "@/features/docs/service/revisions";
import { featureOn, loadAiSettings } from "@/features/ai/settings";
import { can } from "@/server/authz";

/** Every page in (app) requires a signed-in, active user. */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  const actor = await requireActor();
  const [reviews, majors, approvals, unread, ai, showChanges] = await Promise.all([
    reviewQueue(actor),
    openMajorIncidents(),
    myPendingApprovals(actor),
    unreadNotifications(actor),
    loadAiSettings(),
    mayViewCalendar(actor),
  ]);
  return (
    <div className="min-h-dvh">
      <AppHeader
        actor={actor}
        appName={config().APP_NAME}
        reviewCount={reviews.length}
        approvalCount={approvals.length}
        showChanges={showChanges}
        unreadCount={unread}
        canAsk={can(actor, "ai.ask") && featureOn(ai, "ask")}
        showDocGaps={can(actor, "ai.docGaps") && featureOn(ai, "ask")}
      />
      {majors.length > 0 && (
        // Spec: a major incident shows a banner to everyone (Teams broadcast comes in Phase 4).
        <div className="bg-danger text-white" role="alert" data-testid="major-incident-banner">
          <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
            <Siren className="size-4 shrink-0" aria-hidden />
            <span className="font-semibold">Major incident:</span>
            {majors.map((m) => (
              <Link key={m.id} href={`/tickets/${m.key}`} className="underline underline-offset-2">
                {m.title}
              </Link>
            ))}
            <span className="opacity-90">IT is working on it. No need to report it again.</span>
          </div>
        </div>
      )}
      {children}
    </div>
  );
}
