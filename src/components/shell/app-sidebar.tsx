import Link from "next/link";
import { BookOpen } from "lucide-react";
import type { NavSection } from "./nav-types";
import { SidebarNav } from "./sidebar-nav";

/** The main menu on the left of every signed-in page, from the large breakpoint up (owner, 2026-12-03). */
export function AppSidebar({ appName, sections }: { appName: string; sections: NavSection[] }) {
  return (
    <aside className="bg-muted/30 no-print sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r lg:flex">
      <Link
        href="/"
        className="flex h-14 shrink-0 items-center gap-2 border-b px-4 text-sm leading-tight font-semibold"
      >
        <BookOpen className="text-primary size-5 shrink-0" aria-hidden />
        {/* A long name wraps to a second line rather than being cut off. */}
        <span className="line-clamp-2">{appName}</span>
      </Link>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <SidebarNav sections={sections} />
      </div>
    </aside>
  );
}
