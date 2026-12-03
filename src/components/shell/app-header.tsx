import Link from "next/link";
import { Bell, BookOpen } from "lucide-react";
import { QuickSearch } from "@/features/docs/search/quick-search";
import { labelRoles } from "@/lib/roles";
import type { Actor } from "@/server/actor";
import type { NavSection } from "./nav-types";
import { MobileNav } from "./sidebar-nav";
import { UserMenu } from "./user-menu";

export function roleLabels(actor: Actor): string[] {
  return labelRoles(actor.roles);
}

/**
 * The bar above every signed-in page: search, notifications and the account. The menu is on the
 * left (AppSidebar); on narrower screens the menu button here opens it as a drawer.
 */
export function AppHeader({
  actor,
  appName,
  sections,
  unreadCount = 0,
  canAsk = false,
}: {
  actor: Actor;
  appName: string;
  /** The main menu, for the drawer on narrow screens. */
  sections: NavSection[];
  /** Unread notifications (the bell). */
  unreadCount?: number;
  /** Ask the docs is on and this person may use it (IT staff, decision 40). */
  canAsk?: boolean;
}) {
  return (
    <header className="bg-background/95 supports-[backdrop-filter]:bg-background/80 no-print sticky top-0 z-40 border-b backdrop-blur">
      <div className="flex h-14 items-center gap-2 px-4">
        <MobileNav sections={sections} appName={appName} />
        <Link href="/" className="flex min-w-0 items-center gap-2 font-semibold lg:hidden">
          <BookOpen className="text-primary size-5 shrink-0" aria-hidden />
          <span className="hidden truncate sm:inline">{appName}</span>
        </Link>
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
