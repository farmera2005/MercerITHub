"use client";

import { BookOpen, FileText, FolderOpen, Lock, Search, Ticket } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { quickSearchAction } from "./actions";
import type { SearchResult } from "./service";
import { Snippet } from "./snippet";

const ICON = { page: FileText, chapter: FolderOpen, book: BookOpen } as const;

/** The header search box: Ctrl+K (or /) opens it, results show as you type. */
export function QuickSearch({ canAsk = false }: { canAsk?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [tickets, setTickets] = useState<Array<{ id: string; key: string; title: string; status: string }>>([]);
  const [total, setTotal] = useState(0);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable=true]");
      if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function search(value: string) {
    setQ(value);
    setActive(0);
    const n = ++seq.current;
    if (!value.trim()) {
      setResults([]);
      setTickets([]);
      setTotal(0);
      setLoading(false);
      return;
    }
    setLoading(true);
    setTimeout(async () => {
      if (n !== seq.current) return;
      const res = await quickSearchAction({ q: value });
      if (n !== seq.current) return;
      setLoading(false);
      if (res.ok) {
        setResults(res.data.results);
        setTickets(res.data.tickets);
        setTotal(res.data.total);
      }
    }, 150);
  }

  function go(url: string) {
    setOpen(false);
    router.push(url);
  }

  const fullUrl = `/search?q=${encodeURIComponent(q)}`;
  const askUrl = `${fullUrl}&ask=1`;
  // One list for the arrow keys: tickets (agents) first, then docs.
  const urls = [...tickets.map((t) => `/tickets/${t.key}`), ...results.map((r) => r.url)];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-muted-foreground hover:bg-accent flex h-9 items-center gap-2 rounded-md border px-3 text-sm"
        data-testid="quick-search-open"
        aria-label="Quick search (Ctrl+K)"
      >
        <Search className="size-4" aria-hidden />
        <span className="hidden md:inline">Search</span>
        <kbd className="bg-muted hidden rounded px-1.5 font-mono text-[10px] lg:inline">Ctrl K</kbd>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-0 p-0 sm:max-w-2xl" showClose={false}>
          <DialogTitle className="sr-only">Search docs</DialogTitle>
          <DialogDescription className="sr-only">Type to search pages, chapters and books.</DialogDescription>
          <div className="flex items-center gap-2 border-b px-4">
            <Search className="text-muted-foreground size-4 shrink-0" aria-hidden />
            <input
              autoFocus
              value={q}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive((a) => Math.min(a + 1, urls.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((a) => Math.max(a - 1, 0));
                } else if (e.key === "Enter" && q.trim()) {
                  e.preventDefault();
                  if (canAsk && (e.ctrlKey || e.metaKey)) return go(askUrl);
                  const url = urls[active];
                  go(url && !e.shiftKey ? url : fullUrl);
                }
              }}
              placeholder="Search docs…  (try type:page or tag:system=Plex)"
              aria-label="Search docs"
              role="combobox"
              aria-expanded={urls.length > 0}
              aria-controls="quick-search-results"
              aria-activedescendant={urls[active] ? `qs-${active}` : undefined}
              className="h-12 w-full bg-transparent text-sm outline-none"
            />
          </div>
          <ul id="quick-search-results" role="listbox" className="max-h-[60vh] overflow-y-auto p-2">
            {tickets.map((t, i) => (
              <li
                key={t.id}
                id={`qs-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => go(`/tickets/${t.key}`)}
                className={cn("cursor-pointer rounded-md px-3 py-2", i === active && "bg-accent")}
                data-testid="quick-search-ticket"
              >
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Ticket className="text-muted-foreground size-4 shrink-0" aria-hidden />
                  <span className="text-muted-foreground font-mono text-xs">{t.key}</span>
                  <span className="truncate">{t.title}</span>
                  <span className="text-muted-foreground ml-auto shrink-0 text-xs font-normal">
                    {t.status.toLowerCase().replace("_", " ")}
                  </span>
                </div>
              </li>
            ))}
            {results.map((r, j) => {
              const Icon = ICON[r.type];
              const i = tickets.length + j;
              return (
                <li
                  key={r.id}
                  id={`qs-${i}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => go(r.url)}
                  className={cn("cursor-pointer rounded-md px-3 py-2", i === active && "bg-accent")}
                  data-testid="quick-search-result"
                >
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Icon className="text-muted-foreground size-4 shrink-0" aria-hidden />
                    <span className="truncate">{r.title}</span>
                    {r.isSensitive && <Lock className="size-3 shrink-0" aria-label="Sensitive" />}
                    <span className="text-muted-foreground ml-auto shrink-0 truncate text-xs font-normal">
                      {[...r.context, r.section].filter(Boolean).join(" › ")}
                    </span>
                  </div>
                  {r.snippet.length > 0 && (
                    <p className="text-muted-foreground mt-0.5 line-clamp-2 pl-6 text-xs">
                      <Snippet segments={r.snippet} />
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {q.trim() && (
            <div className="text-muted-foreground flex items-center justify-between border-t px-4 py-2 text-xs">
              <span>
                {loading ? "Searching…" : total === 0 ? "No matches." : `${total} result${total === 1 ? "" : "s"}`}
              </span>
              <span className="flex items-center gap-3">
                {canAsk && (
                  <button
                    type="button"
                    className="hover:text-foreground underline"
                    onClick={() => go(askUrl)}
                    data-testid="quick-search-ask"
                  >
                    Ask the docs (Ctrl+Enter)
                  </button>
                )}
                <button type="button" className="hover:text-foreground underline" onClick={() => go(fullUrl)}>
                  See all results (Shift+Enter)
                </button>
              </span>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
