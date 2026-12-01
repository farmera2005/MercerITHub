"use client";

import { CheckCircle2, FileText, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { quickSearchAction } from "@/features/docs/search/actions";
import type { SearchResult } from "@/features/docs/search/service";
import { Snippet } from "@/features/docs/search/snippet";
import { recordDeflectionAction } from "../ticket-actions";
import { TicketForm, type TicketFormOptions } from "./ticket-form";

/**
 * The portal's front door (spec): one "Describe your problem" box that shows matching help
 * articles first; "This solved it" counts a deflection; otherwise the form opens with the words
 * already in it. Phase 3 adds AI answers in the same place.
 */
export function DescribeProblem({ o }: { o: TicketFormOptions }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searched, setSearched] = useState("");
  const [solved, setSolved] = useState<string>();
  const [form, setForm] = useState(false);
  // Results only count while the box still has enough words in it.
  const shown = q.trim().length >= 3 ? results : [];

  useEffect(() => {
    const term = q.trim();
    if (term.length < 3) return;
    const timer = setTimeout(async () => {
      const r = await quickSearchAction({ q: term });
      if (r.ok) {
        setResults(r.data.results.filter((x) => x.type === "page").slice(0, 5));
        setSearched(term);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [q]);

  if (solved) {
    return (
      <div
        className="border-primary/30 bg-primary/5 flex items-start gap-3 rounded-lg border p-4"
        role="status"
        data-testid="solved"
      >
        <CheckCircle2 className="text-primary mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="grid gap-1 text-sm">
          <p className="font-medium">Glad that helped.</p>
          <p className="text-muted-foreground">
            No ticket needed.{" "}
            <button type="button" className="underline" onClick={() => setSolved(undefined)}>
              Something else?
            </button>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <div className="relative">
        <Search className="text-muted-foreground absolute top-1/2 left-3 size-5 -translate-y-1/2" aria-hidden />
        <Input
          aria-label="Describe your problem"
          placeholder='Describe your problem, e.g. "can&apos;t connect to VPN"'
          className="h-12 pl-10 text-base"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          data-testid="describe-problem"
        />
      </div>

      {shown.length > 0 && !form && (
        <section className="grid gap-2" aria-label="Help articles" data-testid="suggestions">
          <h2 className="text-muted-foreground text-sm">These might help:</h2>
          <ul className="grid gap-2">
            {shown.map((r) => (
              <li key={r.id + (r.section ?? "")} className="grid gap-1 rounded-lg border p-3">
                <Link href={r.url} target="_blank" className="flex items-center gap-1.5 font-medium hover:underline">
                  <FileText className="text-muted-foreground size-4" aria-hidden />
                  {r.title}
                  {r.section && <span className="text-muted-foreground font-normal">› {r.section}</span>}
                </Link>
                <p className="text-muted-foreground line-clamp-2 text-sm">
                  <Snippet segments={r.snippet} />
                </p>
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      await recordDeflectionAction({ query: searched, outcome: "SOLVED", pageId: r.id });
                      setSolved(r.id);
                    }}
                  >
                    <CheckCircle2 aria-hidden /> This solved it
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!form ? (
        <div>
          <Button
            type="button"
            variant={shown.length ? "outline" : "default"}
            onClick={() => setForm(true)}
            data-testid="open-form"
          >
            {shown.length ? "None of these helped: tell IT" : "Tell IT about it"}
          </Button>
        </div>
      ) : (
        <TicketForm
          mode="portal"
          o={o}
          initialTitle={q.trim().slice(0, 200)}
          onCreated={(t) => {
            if (searched) void recordDeflectionAction({ query: searched, outcome: "TICKET_OPENED", ticketId: t.id });
          }}
        />
      )}
    </div>
  );
}
