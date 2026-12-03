"use client";

import {
  BookOpen,
  ChevronDown,
  CircleCheck,
  House,
  LifeBuoy,
  Menu,
  Plus,
  Settings,
  Ticket,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { currentHref } from "./nav-match";
import { isHeading, type NavIcon, type NavLink, type NavSection } from "./nav-types";

const ICONS: Record<NavIcon, LucideIcon> = {
  home: House,
  tickets: Ticket,
  docs: BookOpen,
  admin: Settings,
  new: Plus,
  help: LifeBuoy,
  approvals: CircleCheck,
};

function Row({ link, current, onNavigate }: { link: NavLink; current: boolean; onNavigate?: () => void }) {
  const Icon = link.icon ? ICONS[link.icon] : undefined;
  return (
    <Link
      href={link.href}
      onClick={onNavigate}
      aria-current={current ? "page" : undefined}
      data-testid={link.testId}
      className={cn(
        "hover:bg-accent flex items-center gap-2 rounded-md px-3 py-1.5",
        current && "bg-accent text-foreground font-medium",
      )}
    >
      {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
      <span className="min-w-0 flex-1 truncate">{link.label}</span>
      {link.count != null &&
        (link.countBadge ? (
          <span
            className="bg-primary text-primary-foreground rounded-full px-1.5 text-xs"
            data-testid={link.countTestId}
          >
            {link.count}
          </span>
        ) : (
          <span className="text-muted-foreground text-xs tabular-nums" data-testid={link.countTestId}>
            {link.count}
          </span>
        ))}
    </Link>
  );
}

/** The main menu: links, and groups (Tickets, Documentation) that open and close. */
export function SidebarNav({ sections, onNavigate }: { sections: NavSection[]; onNavigate?: () => void }) {
  const path = usePathname();
  const params = useSearchParams();
  const current = currentHref(sections, path, new URLSearchParams(params.toString()));
  // Groups start open; closing one lasts until the page is reloaded (the layout stays mounted).
  const [closed, setClosed] = useState<Record<string, boolean>>({});

  return (
    <nav aria-label="Main" className="grid gap-1 text-sm">
      {sections.map((s) => {
        if (s.kind === "link")
          return <Row key={s.link.href} link={s.link} current={current === s.link.href} onNavigate={onNavigate} />;
        const open = !closed[s.id];
        const Icon = ICONS[s.icon];
        return (
          <div key={s.id} className="grid gap-0.5">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`nav-${s.id}`}
              onClick={() => setClosed((c) => ({ ...c, [s.id]: open }))}
              className="hover:bg-accent flex items-center gap-2 rounded-md px-3 py-1.5 text-left font-medium"
              data-testid={`nav-group-${s.id}`}
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              <span className="flex-1">{s.label}</span>
              <ChevronDown
                className={cn("text-muted-foreground size-4 transition-transform", !open && "-rotate-90")}
                aria-hidden
              />
            </button>
            {open && (
              <ul id={`nav-${s.id}`} className="border-border ml-5 grid gap-0.5 border-l pl-2" aria-label={s.label}>
                {s.items.map((e) =>
                  isHeading(e) ? (
                    <li
                      key={`h-${e.heading}`}
                      className="text-muted-foreground px-3 pt-2 pb-0.5 text-[11px] font-semibold tracking-wide uppercase"
                    >
                      {e.heading}
                    </li>
                  ) : (
                    <li key={e.href}>
                      <Row link={e} current={current === e.href} onNavigate={onNavigate} />
                    </li>
                  ),
                )}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}

/** Below the large breakpoint the sidebar is hidden: this button opens the same menu as a drawer. */
export function MobileNav({ sections, appName }: { sections: NavSection[]; appName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Trigger
        className="hover:bg-accent rounded-md p-2 lg:hidden"
        aria-label="Menu"
        data-testid="mobile-menu"
      >
        <Menu className="size-5" aria-hidden />
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50 lg:hidden" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="bg-background fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r shadow-lg lg:hidden"
        >
          <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4 font-semibold">
            <BookOpen className="text-primary size-5" aria-hidden />
            <DialogPrimitive.Title className="truncate">{appName}</DialogPrimitive.Title>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <SidebarNav sections={sections} onNavigate={() => setOpen(false)} />
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
