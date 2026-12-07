import Link from "next/link";
import { Bell, BookOpen, CalendarClock, CircleCheck, LifeBuoy, Settings, Ticket } from "lucide-react";
import { QuickSearch } from "@/features/docs/search/quick-search";
import { labelRoles } from "@/lib/roles";
import type { Actor } from "@/server/actor";
import { can } from "@/server/authz";
import { ReportsMenu } from "./reports-menu";
import { UserMenu } from "./user-menu";

export function roleLabels(actor: Actor): string[] {
  return labelRoles(actor.roles);
}

/** Top bar for every signed-in page. Server component: permission checks via can(). */
export function AppHeader({
  actor,
  appName,
  reviewCount = 0,
  approvalCount = 0,
  showChanges = false,
  unreadCount = 0,
  canAsk = false,
  showDocGaps = false,
}: {
  actor: Actor;
  appName: string;
  reviewCount?: number;
  /** Requests waiting for this person's decision; the link shows only when there are some. */
  approvalCount?: number;
  /** Changes → Calendar: agents and the change approval group. */
  showChanges?: boolean;
  /** Unread notifications (the bell). */
  unreadCount?: number;
  /** Ask the docs is on and this person may use it (IT staff, decision 40). */
  canAsk?: boolean;
  /** The AI reports (Doc gaps, the digest, the evaluation) for Knowledge Managers and Admins, while AI is on. */
  showDocGaps?: boolean;
}) {
  return (
    <header className="bg-background/95 supports-[backdrop-filter]:bg-background/80 no-print sticky top-0 z-40 border-b backdrop-blur">
      <div className="mx-auto flex h-14 max-w-screen-2xl items-center gap-4 px-4">
        <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold">
          <BookOpen className="text-primary size-5" aria-hidden />
          <span className="hidden sm:inline">{appName}</span>
        </Link>
        <nav
          className="flex min-w-0 [scrollbar-width:none] items-center gap-1 overflow-x-auto text-sm whitespace-nowrap"
          aria-label="Main"
        >
          {can(actor, "tickets.work") && (
            <Link href="/tickets" className="hover:bg-accent flex items-center gap-1 rounded-md px-3 py-1.5">
              <Ticket className="size-4" aria-hidden />
              Tickets
            </Link>
          )}
          {showChanges && (
            <Link href="/changes" className="hover:bg-accent flex items-center gap-1 rounded-md px-3 py-1.5">
              <CalendarClock className="size-4" aria-hidden />
              Changes
            </Link>
          )}
          <Link href="/portal" className="hover:bg-accent flex items-center gap-1 rounded-md px-3 py-1.5">
            <LifeBuoy className="size-4" aria-hidden />
            Get help
          </Link>
          {approvalCount > 0 && (
            <Link href="/approvals" className="hover:bg-accent flex items-center gap-1 rounded-md px-3 py-1.5">
              <CircleCheck className="size-4" aria-hidden />
              Approvals
              <span
                className="bg-primary text-primary-foreground rounded-full px-1.5 text-xs"
                data-testid="approval-count"
              >
                {approvalCount}
              </span>
            </Link>
          )}
          <Link href="/shelves" className="hover:bg-accent rounded-md px-3 py-1.5">
            Docs
          </Link>
          {can(actor, "docs.review") && (
            <Link href="/reviews" className="hover:bg-accent flex items-center gap-1 rounded-md px-3 py-1.5">
              Reviews
              {reviewCount > 0 && (
                <span
                  className="bg-primary text-primary-foreground rounded-full px-1.5 text-xs"
                  data-testid="review-count"
                >
                  {reviewCount}
                </span>
              )}
            </Link>
          )}
          <Link href="/tags" className="hover:bg-accent rounded-md px-3 py-1.5">
            Tags
          </Link>
          <ReportsMenu
            items={[
              ...(can(actor, "docs.staleReport") ? [{ href: "/reports/stale-docs", label: "Stale docs" }] : []),
              ...(can(actor, "docs.review") ? [{ href: "/reports/feedback", label: "Feedback" }] : []),
              ...(showDocGaps
                ? [
                    { href: "/reports/doc-gaps", label: "Doc gaps" },
                    { href: "/reports/digest", label: "Weekly digest" },
                  ]
                : []),
              ...(showDocGaps && can(actor, "ai.evaluation")
                ? [{ href: "/reports/evaluation", label: "AI evaluation" }]
                : []),
            ]}
          />
          {can(actor, "docs.manageTemplates") && (
            <Link href="/templates" className="hover:bg-accent rounded-md px-3 py-1.5">
              Templates
            </Link>
          )}
          {can(actor, "admin.access") && (
            <Link href="/admin" className="hover:bg-accent flex items-center gap-1 rounded-md px-3 py-1.5">
              <Settings className="size-4" aria-hidden />
              Admin
            </Link>
          )}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <QuickSearch canAsk={canAsk} />
          <Link
            href="/notifications"
            className="hover:bg-accent relative rounded-md p-2"
            aria-label={unreadCount ? `Notifications: ${unreadCount} unread` : "Notifications"}
            data-testid="notifications-bell"
          >
            <Bell className="size-4" aria-hidden />
            {unreadCount > 0 && (
              <span
                className="bg-primary text-primary-foreground absolute -top-0.5 -right-0.5 min-w-4 rounded-full px-1 text-center text-[10px] leading-4"
                data-testid="unread-count"
              >
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            )}
          </Link>
          <UserMenu name={actor.displayName} roles={roleLabels(actor)} isBreakGlass={!!actor.isBreakGlass} />
        </div>
      </div>
    </header>
  );
}
