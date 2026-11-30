"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileText, Folder, Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TreeNode } from "../service/tree-types";
import { bookUrl, chapterUrl, pageUrl } from "../urls";

/** Left sidebar: the book's chapters and pages; the item at the current URL is highlighted. */
export function BookTree({ book, tree }: { book: { slug: string; name: string }; tree: TreeNode[] }) {
  const pathname = usePathname();
  const isCurrent = (type: string, slug: string) =>
    pathname.startsWith(type === "PAGE" ? pageUrl(book.slug, slug) : chapterUrl(book.slug, slug)) &&
    /^(\/|$)/.test(pathname.slice((type === "PAGE" ? pageUrl(book.slug, slug) : chapterUrl(book.slug, slug)).length));
  const pageLink = (p: { id: string; slug: string; title: string; status: string; isSensitive: boolean }) => (
    <Link
      href={pageUrl(book.slug, p.slug)}
      aria-current={isCurrent("PAGE", p.slug) ? "page" : undefined}
      className={cn(
        "hover:bg-accent flex items-center gap-1.5 rounded px-2 py-1",
        isCurrent("PAGE", p.slug) && "bg-accent font-medium",
        p.status !== "PUBLISHED" && "text-muted-foreground italic",
      )}
    >
      <FileText className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{p.title}</span>
      {p.isSensitive && <Lock className="ml-auto size-3 shrink-0" aria-label="Sensitive" />}
    </Link>
  );
  return (
    <nav aria-label="Book contents" className="no-print text-sm">
      <Link href={bookUrl(book.slug)} className="mb-2 block font-semibold hover:underline">
        {book.name}
      </Link>
      <ul className="grid gap-0.5">
        {tree.map((n) =>
          n.type === "PAGE" ? (
            <li key={n.id}>{pageLink(n)}</li>
          ) : (
            <li key={n.id}>
              <Link
                href={chapterUrl(book.slug, n.slug)}
                className={cn(
                  "hover:bg-accent flex items-center gap-1.5 rounded px-2 py-1",
                  isCurrent("CHAPTER", n.slug) && "bg-accent font-medium",
                )}
              >
                <Folder className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{n.name}</span>
              </Link>
              {n.pages.length > 0 && (
                <ul className="ml-3 grid gap-0.5 border-l pl-1">
                  {n.pages.map((p) => (
                    <li key={p.id}>{pageLink(p)}</li>
                  ))}
                </ul>
              )}
            </li>
          ),
        )}
      </ul>
    </nav>
  );
}
