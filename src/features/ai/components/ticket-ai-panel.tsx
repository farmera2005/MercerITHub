"use client";

import { Check, Loader2, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { TicketAiPanel as PanelData } from "../ticket-panel";
import { acceptTriageAction, rateSuggestionAction, ticketAiPanelAction, linkRelatedPageAction } from "../actions";
import {
  addCitation,
  addCite,
  addText,
  CitedText,
  events,
  FeedbackButtons,
  SourceList,
  type Block,
  type FeedbackValue,
  type StreamCitation,
} from "./stream";

type Kind = "fix" | "reply";
interface DraftState {
  blocks: Block[];
  citations: StreamCitation[];
  status: "drafting" | "done" | "error";
  error?: string;
  id?: string;
  feedback?: FeedbackValue | null;
  notes?: string | null;
}
type Field = NonNullable<PanelData["triage"]>["fields"][number];

const FIELD_LABELS: Record<Field["field"], string> = {
  category: "Category",
  subcategory: "Subcategory",
  service: "Service",
  site: "Site",
  group: "Assignment group",
  urgency: "Urgency",
  impact: "Impact",
};

const fromSaved = (d: PanelData["fix"] | PanelData["reply"]): DraftState | null =>
  d
    ? { blocks: d.blocks, citations: d.citations, status: "done", id: d.id, feedback: d.feedback, notes: d.notes }
    : null;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A drafted reply as editor HTML: blank lines make paragraphs, single line breaks stay. */
export function draftHtml(text: string) {
  return text
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function Heading({ children }: { children: React.ReactNode }) {
  return <h4 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">{children}</h4>;
}

/**
 * The AI panel on a ticket (PLAN.md §12.2), for agents: suggested fields to accept, possible
 * duplicates, related pages and resolved tickets, and Draft a fix / Draft a reply on request.
 */
export function TicketAiPanel({
  ticketId,
  ticketKey,
  initial,
  editable,
}: {
  ticketId: string;
  ticketKey: string;
  initial: PanelData;
  editable: boolean;
}) {
  const router = useRouter();
  const [panel, setPanel] = useState(initial);
  const [drafts, setDrafts] = useState<Record<Kind, DraftState | null>>({
    fix: fromSaved(initial.fix),
    reply: fromSaved(initial.reply),
  });
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const abort = useRef<AbortController | null>(null);

  async function refresh() {
    const r = await ticketAiPanelAction({ ticketId });
    if (r.ok && r.data) setPanel(r.data);
    return r.ok ? r.data : null;
  }

  // Triage runs in the worker right after the ticket is created: check back until it's in.
  useEffect(() => {
    if (!initial.pending) return;
    let tries = 0;
    const timer = setInterval(async () => {
      tries++;
      const next = await refresh();
      if (!next?.pending || tries >= 30) clearInterval(timer);
    }, 2000);
    return () => clearInterval(timer);
    // Only for the panel as first rendered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function accept(fields: Field["field"][]) {
    if (!panel.triage) return;
    setBusy(true);
    setError(undefined);
    const r = await acceptTriageAction({ suggestionId: panel.triage.id, fields });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    await refresh();
    router.refresh();
  }

  async function linkFromPanel(pageId: string, anchor: string) {
    setBusy(true);
    setError(undefined);
    const r = await linkRelatedPageAction({ ticketId, pageId, anchor });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setPanel((p) => ({ ...p, pages: p.pages.map((x) => (x.pageId === pageId ? { ...x, used: true } : x)) }));
    router.refresh();
  }

  async function rate(id: string, feedback: FeedbackValue, apply: () => void) {
    apply();
    await rateSuggestionAction({ suggestionId: id, feedback });
  }

  const set = (kind: Kind, fn: (d: DraftState) => DraftState) =>
    setDrafts((ds) => ({ ...ds, [kind]: ds[kind] ? fn(ds[kind]!) : ds[kind] }));

  async function draft(kind: Kind, withNotes?: string) {
    abort.current = new AbortController();
    setDrafts((ds) => ({ ...ds, [kind]: { blocks: [], citations: [], status: "drafting", notes: withNotes } }));
    try {
      const res = await fetch(`/api/v1/ai/tickets/${encodeURIComponent(ticketKey)}/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, notes: withNotes || undefined }),
        signal: abort.current.signal,
      });
      if (!res.ok || !res.body) {
        const problem = (await res.json().catch(() => ({}))) as { detail?: string; title?: string };
        set(kind, (d) => ({ ...d, status: "error", error: problem.detail ?? problem.title ?? "Couldn't draft." }));
        return;
      }
      for await (const { event, data } of events(res.body)) {
        if (event === "text")
          set(kind, (d) => ({ ...d, blocks: addText(d.blocks, data.index as number, data.text as string) }));
        else if (event === "citation") {
          const c = data as unknown as StreamCitation & { index: number };
          set(kind, (d) => ({ ...d, blocks: addCite(d.blocks, c.index, c.n), citations: addCitation(d.citations, c) }));
        } else if (event === "done") set(kind, (d) => ({ ...d, status: "done", id: data.suggestionId as string }));
        else if (event === "error") set(kind, (d) => ({ ...d, status: "error", error: data.message as string }));
      }
      set(kind, (d) =>
        d.status === "drafting" ? { ...d, status: "error", error: "The draft stopped. Try again." } : d,
      );
    } catch (err) {
      set(kind, (d) => ({
        ...d,
        status: "error",
        error: (err as Error).name === "AbortError" ? "Stopped." : "Couldn't reach IT Hub. Try again.",
      }));
    }
  }

  const drafting = drafts.fix?.status === "drafting" || drafts.reply?.status === "drafting";
  const triageOpen = panel.triage?.fields.filter((f) => !f.applied) ?? [];
  const text = (d: DraftState) => d.blocks.map((b) => b.text).join("");

  return (
    <section
      className="bg-muted/40 grid min-w-0 grid-cols-1 gap-4 rounded-lg border p-3 text-sm"
      aria-label="AI suggestions"
      data-testid="ai-panel"
    >
      <h3 className="flex items-center gap-2 text-xs font-semibold tracking-wide uppercase">
        <Sparkles className="text-primary size-4" aria-hidden /> AI suggestions
        <span className="bg-background text-muted-foreground ml-auto rounded border px-1.5 py-0.5 text-[0.65rem] font-normal tracking-normal normal-case">
          AI-generated
        </span>
      </h3>
      {error && (
        <p className="text-danger text-xs" role="alert">
          {error}
        </p>
      )}

      {panel.budgetBlocked && (
        <p className="text-muted-foreground text-xs" data-testid="ai-budget-paused">
          This month&apos;s AI budget is spent, so new suggestions and drafts are paused until the 1st. Related pages
          and possible duplicates still work.
        </p>
      )}

      {panel.pending && !panel.triage && (
        <p className="text-muted-foreground flex items-center gap-2 text-xs" data-testid="ai-pending">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> Looking at this ticket…
        </p>
      )}

      {panel.triage && panel.triage.fields.length > 0 && (
        <div className="grid grid-cols-1 gap-1.5" data-testid="ai-triage">
          <div className="flex items-center gap-2">
            <Heading>Suggested fields</Heading>
            {editable && triageOpen.length > 1 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ml-auto h-6 px-2 text-xs"
                disabled={busy}
                onClick={() => void accept(triageOpen.map((f) => f.field))}
              >
                Accept all
              </Button>
            )}
          </div>
          <ul className="grid grid-cols-1 gap-1">
            {panel.triage.fields.map((f) => (
              <li key={f.field} className="flex items-start gap-2" data-testid="ai-triage-field" title={f.reason}>
                <div className="min-w-0 flex-1">
                  <span className="text-muted-foreground text-xs">{FIELD_LABELS[f.field]}</span>
                  <p className="truncate">
                    {f.label} <span className="text-muted-foreground text-xs">{Math.round(f.confidence * 100)}%</span>
                  </p>
                </div>
                {f.applied ? (
                  <span className="text-success inline-flex items-center gap-1 text-xs">
                    <Check className="size-3.5" aria-hidden /> Set
                  </span>
                ) : (
                  editable && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      disabled={busy}
                      aria-label={`Accept ${FIELD_LABELS[f.field]}: ${f.label}`}
                      onClick={() => void accept([f.field])}
                    >
                      Accept
                    </Button>
                  )
                )}
              </li>
            ))}
          </ul>
          <div className="text-muted-foreground flex items-center gap-1 text-xs">
            <span>Were these right?</span>
            <FeedbackButtons
              value={panel.triage.feedback}
              onRate={(f) =>
                void rate(panel.triage!.id, f, () =>
                  setPanel((p) => ({ ...p, triage: p.triage && { ...p.triage, feedback: f } })),
                )
              }
            />
          </div>
        </div>
      )}

      {panel.duplicates.length > 0 && (
        <div className="grid grid-cols-1 gap-1" data-testid="ai-duplicates">
          <Heading>Possible duplicates</Heading>
          <ul className="grid grid-cols-1 gap-0.5">
            {panel.duplicates.map((d) => (
              <li key={d.ticketId}>
                <Link href={`/tickets/${d.key}`} className="hover:underline">
                  <span className="font-mono text-xs">{d.key}</span> {d.title}
                </Link>{" "}
                <span className="text-muted-foreground text-xs">{Math.round(d.similarity * 100)}% similar</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {panel.features.panel && (
        <>
          {panel.pages.length > 0 && (
            <div className="grid grid-cols-1 gap-1" data-testid="ai-pages">
              <Heading>Related pages</Heading>
              <ul className="grid grid-cols-1 gap-1">
                {panel.pages.map((p) => (
                  <li key={p.pageId} className="flex items-start gap-2">
                    <a href={p.url} className="min-w-0 flex-1 hover:underline">
                      {p.title} <span className="text-muted-foreground text-xs">· {p.book}</span>
                    </a>
                    {p.used ? (
                      <span className="text-success inline-flex items-center gap-1 text-xs">
                        <Check className="size-3.5" aria-hidden /> Linked
                      </span>
                    ) : (
                      editable && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 shrink-0 px-2 text-xs"
                          disabled={busy}
                          onClick={() => void linkFromPanel(p.pageId, p.anchor)}
                        >
                          Used this
                        </Button>
                      )
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {panel.resolved.length > 0 && (
            <div className="grid grid-cols-1 gap-1" data-testid="ai-resolved">
              <Heading>Similar resolved tickets</Heading>
              <ul className="grid grid-cols-1 gap-1">
                {panel.resolved.map((r) => (
                  <li key={r.ticketId}>
                    <details>
                      <summary className="cursor-pointer">
                        <span className="font-mono text-xs">{r.key}</span> {r.title}
                      </summary>
                      <p className="text-muted-foreground mt-1 text-xs">
                        <span className="text-foreground">Fixed:</span> {r.resolution}
                      </p>
                      <Link href={`/tickets/${r.key}`} className="text-xs underline">
                        Open {r.key}
                      </Link>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={drafting || panel.budgetBlocked}
              onClick={() => void draft("fix")}
              data-testid="ai-draft-fix"
            >
              Draft a fix
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={drafting || panel.budgetBlocked}
              onClick={() => void draft("reply")}
              data-testid="ai-draft-reply"
            >
              Draft a reply
            </Button>
            {drafting && (
              <Button type="button" size="sm" variant="ghost" onClick={() => abort.current?.abort()}>
                Stop
              </Button>
            )}
          </div>

          {(["fix", "reply"] as const).map((kind) => {
            const d = drafts[kind];
            if (!d) return null;
            return (
              <div
                key={kind}
                className="bg-background grid grid-cols-1 gap-2 rounded border p-3"
                data-testid={`ai-${kind}`}
              >
                <Heading>{kind === "fix" ? "Suggested fix" : "Draft reply"}</Heading>
                {d.notes && <p className="text-muted-foreground text-xs">With your notes: {d.notes}</p>}
                {d.status === "error" ? (
                  <p className="text-danger text-xs" data-testid="ai-draft-error">
                    {d.error}
                  </p>
                ) : (
                  <CitedText blocks={d.blocks} citations={d.citations} streaming={d.status === "drafting"} />
                )}
                <SourceList citations={d.citations} />
                {d.status === "done" && (
                  <div className="text-muted-foreground flex flex-wrap items-center gap-1 text-xs">
                    {kind === "reply" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="mr-1 h-6 px-2 text-xs"
                        onClick={() =>
                          window.dispatchEvent(
                            new CustomEvent("ithub:draft-reply", { detail: { ticketId, html: draftHtml(text(d)) } }),
                          )
                        }
                      >
                        Use in reply
                      </Button>
                    )}
                    {kind === "fix" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="mr-1 h-6 px-2 text-xs"
                        onClick={() => setNotesOpen((o) => !o)}
                      >
                        Re-run with my notes
                      </Button>
                    )}
                    {d.id && (
                      <FeedbackButtons
                        value={d.feedback}
                        onRate={(f) => void rate(d.id!, f, () => set(kind, (x) => ({ ...x, feedback: f })))}
                      />
                    )}
                  </div>
                )}
                {kind === "fix" && notesOpen && d.status !== "drafting" && (
                  <form
                    className="grid grid-cols-1 gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setNotesOpen(false);
                      void draft("fix", notes.trim());
                    }}
                  >
                    <Textarea
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      rows={3}
                      maxLength={2000}
                      aria-label="Your notes"
                      placeholder="What you've tried or found out…"
                    />
                    <div>
                      <Button type="submit" size="sm" disabled={!notes.trim()}>
                        Re-run
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}
