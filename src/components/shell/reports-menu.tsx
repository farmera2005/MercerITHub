"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * The docs reports in the top bar: one link when there's one, otherwise a "Reports" menu, so the
 * bar stays short for Knowledge Managers and Admins. The items come from the server (permissions).
 */
export function ReportsMenu({ items }: { items: Array<{ href: string; label: string }> }) {
  const path = usePathname();
  if (!items.length) return null;
  const linkClass = "hover:bg-accent flex items-center gap-1 rounded-md px-3 py-1.5";
  if (items.length === 1)
    return (
      <Link href={items[0]!.href} className={linkClass}>
        {items[0]!.label}
      </Link>
    );
  const active = items.some((i) => path.startsWith(i.href));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(linkClass, "outline-none", active && "bg-accent")} data-testid="reports-menu">
        Reports
        <ChevronDown className="size-3.5" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        {items.map((i) => (
          <DropdownMenuItem key={i.href} asChild>
            <Link href={i.href}>{i.label}</Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
