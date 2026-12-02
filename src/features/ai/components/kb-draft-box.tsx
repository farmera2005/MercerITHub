"use client";

import { BookPlus, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { KbDraftOptions } from "../kb-draft";
import { draftKbArticleAction } from "../actions";

/**
 * "Draft KB article" on a resolved ticket (PLAN.md §12.2): the person picks the book, with the
 * book of the most related page suggested (decision 40). The draft goes to review.
 */
export function KbDraftBox({ ticketId, options }: { ticketId: string; options: KbDraftOptions }) {
  const router = useRouter();
  const [bookId, setBookId] = useState(options.suggestedBookId ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [made, setMade] = useState<{ title: string; url: string }>();

  async function draft() {
    setPending(true);
    setError(undefined);
    const r = await draftKbArticleAction({ ticketId, bookId });
    setPending(false);
    if (!r.ok) return setError(r.fieldErrors?.bookId ?? r.error);
    setMade({ title: r.data.title, url: r.data.url });
    router.refresh();
  }

  return (
    <section className="grid min-w-0 grid-cols-1 gap-2 text-sm" aria-label="Knowledge base" data-testid="kb-draft">
      <h3 className="text-muted-foreground flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase">
        <BookPlus className="size-3.5" aria-hidden /> Knowledge base
      </h3>
      {options.drafts.length > 0 && (
        <ul className="grid grid-cols-1 gap-0.5 text-xs">
          {options.drafts.map((d) => (
            <li key={d.pageId}>
              Drafted:{" "}
              <a href={d.url} className="underline">
                {d.title}
              </a>
            </li>
          ))}
        </ul>
      )}
      {made ? (
        <p className="text-xs" role="status" data-testid="kb-draft-done">
          Draft ready for review:{" "}
          <a href={made.url} className="font-medium underline">
            {made.title}
          </a>
        </p>
      ) : options.budgetBlocked ? (
        <p className="text-muted-foreground text-xs">
          This month&apos;s AI budget is spent: drafting KB articles is paused until the 1st.
        </p>
      ) : options.books.length === 0 ? (
        <p className="text-muted-foreground text-xs">There&apos;s no book you can add pages to.</p>
      ) : (
        <>
          <label className="grid gap-1 text-xs">
            <span className="text-muted-foreground">Book for the article</span>
            <select
              className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
              value={bookId}
              onChange={(e) => setBookId(e.target.value)}
              disabled={pending}
            >
              <option value="">Pick a book…</option>
              {options.books.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {b.id === options.suggestedBookId ? " (suggested)" : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending || !bookId}
              onClick={() => void draft()}
            >
              {pending && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
              Draft KB article
            </Button>
            {pending && <span className="text-muted-foreground text-xs">Writing it, up to a minute…</span>}
          </div>
          <p className="text-muted-foreground text-xs">
            AI fills in the Known Error template from this ticket. It goes to a Knowledge Manager for review.
          </p>
        </>
      )}
      {error && (
        <p className="text-danger text-xs" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
