"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { browserPathFor } from "@/lib/surface";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/teams", label: "Get help", active: (p: string) => p === "/teams" || p.startsWith("/teams/request/") },
  { href: "/teams/tickets", label: "My tickets", active: (p: string) => p.startsWith("/teams/tickets") },
];

/** The tab's own navigation: Get help and My tickets; "Open in browser" for everything else. */
export function TabNav({ name, browserBase }: { name: string; browserBase: string }) {
  const path = usePathname();
  return (
    <header className="border-b">
      <nav className="mx-auto flex max-w-3xl flex-wrap items-center gap-1 px-4 py-2 text-sm" aria-label="IT Hub">
        {TABS.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            aria-current={t.active(path) ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 font-medium",
              t.active(path) ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </Link>
        ))}
        <span className="text-muted-foreground ml-auto hidden text-xs sm:inline" data-testid="tab-person">
          {name}
        </span>
        <a
          href={`${browserBase}${browserPathFor(path)}`}
          target="_blank"
          rel="noreferrer"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs sm:ml-2"
          data-testid="open-in-browser"
        >
          Open in browser <ExternalLink className="size-3" aria-hidden />
        </a>
      </nav>
    </header>
  );
}
