"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { EvaluationView } from "../evaluation";
import {
  deleteEvalQuestionAction,
  deleteEvalTicketAction,
  draftEvalQuestionsAction,
  importEvalTicketsAction,
  saveEvalQuestionAction,
  setEvalQuestionStatusAction,
  startEvalRunAction,
} from "../actions";

type Question = EvaluationView["questions"][number];
type Status = Question["status"];

const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const when = (d: Date | string) =>
  new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function Heading({ children }: { children: React.ReactNode }) {
  return <h2 className="text-lg font-semibold">{children}</h2>;
}

function Message({ text, error }: { text?: string; error?: boolean }) {
  if (!text) return null;
  return (
    <p className={cn("text-sm", error ? "text-danger" : "text-muted-foreground")} role={error ? "alert" : "status"}>
      {text}
    </p>
  );
}

/** One question: edit the wording or the page, then keep or reject it. */
function QuestionRow({ q, onDone }: { q: Question; onDone: () => void }) {
  const [text, setText] = useState(q.question);
  const [page, setPage] = useState(q.expectedPage?.url ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (fn: () => Promise<{ ok: boolean; error?: string; fieldErrors?: Record<string, string> }>) => {
    setBusy(true);
    setError(undefined);
    const r = await fn();
    setBusy(false);
    if (!r.ok) return setError(Object.values(r.fieldErrors ?? {})[0] ?? r.error);
    onDone();
  };
  const changed = text !== q.question || page !== (q.expectedPage?.url ?? "");
  return (
    <li className="grid gap-2 rounded-lg border p-3" data-testid="eval-question">
      <Input value={text} onChange={(e) => setText(e.target.value)} aria-label="Question" disabled={busy} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground text-xs">Answered by</span>
        <Input
          value={page}
          onChange={(e) => setPage(e.target.value)}
          aria-label="Page that answers it"
          className="h-8 max-w-md flex-1 text-xs"
          disabled={busy}
        />
        {q.expectedPage && (
          <a href={q.expectedPage.url} className="text-xs underline" target="_blank" rel="noreferrer">
            {q.expectedPage.title}
          </a>
        )}
        <span className="text-muted-foreground ml-auto text-xs">{q.source === "AI" ? "Drafted by AI" : "Added"}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {(q.status !== "KEPT" || changed) && (
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => run(() => saveEvalQuestionAction({ id: q.id, question: text, page }))}
          >
            {q.status === "KEPT" ? "Save" : "Keep"}
          </Button>
        )}
        {q.status !== "REJECTED" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => run(() => setEvalQuestionStatusAction({ ids: [q.id], status: "REJECTED" }))}
          >
            Reject
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => run(() => deleteEvalQuestionAction({ id: q.id }))}
        >
          Delete
        </Button>
      </div>
      <Message text={error} error />
    </li>
  );
}

/**
 * The evaluation screen (PLAN.md §12.1 J): questions drafted by Claude and reviewed here, past
 * tickets from CSV, and runs with their results.
 */
export function EvaluationScreen({ view }: { view: EvaluationView }) {
  const router = useRouter();
  const [tab, setTab] = useState<Status>(view.questions.some((q) => q.status === "DRAFT") ? "DRAFT" : "KEPT");
  const [bookId, setBookId] = useState("");
  const [perPage, setPerPage] = useState("2");
  const [drafting, setDrafting] = useState(false);
  const [draftMsg, setDraftMsg] = useState<{ text: string; error?: boolean }>();
  const [newQ, setNewQ] = useState({ question: "", page: "" });
  const [addMsg, setAddMsg] = useState<{ text: string; error?: boolean }>();
  const [csv, setCsv] = useState("");
  const [importMsg, setImportMsg] = useState<{ text: string; error?: boolean; lines?: string[] }>();
  const [runMsg, setRunMsg] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);

  const kept = view.questions.filter((q) => q.status === "KEPT").length;
  const toReview = view.questions.filter((q) => q.status === "DRAFT");
  const shown = view.questions.filter((q) => q.status === tab);
  const running = view.runs.some((r) => r.status === "RUNNING");

  // While a run is going, check back.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(t);
  }, [running, router]);

  async function draft() {
    setDrafting(true);
    setDraftMsg(undefined);
    const r = await draftEvalQuestionsAction({ bookId, perPage: Number(perPage), onlyNew: true });
    setDrafting(false);
    if (!r.ok) return setDraftMsg({ text: r.fieldErrors?.bookId ?? r.error, error: true });
    setDraftMsg({
      text: `Drafted ${r.data.drafted} question${r.data.drafted === 1 ? "" : "s"} from ${r.data.pages} page${
        r.data.pages === 1 ? "" : "s"
      }. Review them below.${r.data.failed.length ? ` Couldn't draft from: ${r.data.failed.join(", ")}.` : ""}`,
    });
    setTab("DRAFT");
    router.refresh();
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await saveEvalQuestionAction(newQ);
    setBusy(false);
    if (!r.ok) return setAddMsg({ text: Object.values(r.fieldErrors ?? {})[0] ?? r.error, error: true });
    setNewQ({ question: "", page: "" });
    setAddMsg({ text: "Added." });
    router.refresh();
  }

  async function keepAll() {
    setBusy(true);
    await setEvalQuestionStatusAction({ ids: toReview.map((q) => q.id), status: "KEPT" });
    setBusy(false);
    router.refresh();
  }

  async function importTickets(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setImportMsg(undefined);
    const r = await importEvalTicketsAction({ csv });
    setBusy(false);
    if (!r.ok) return setImportMsg({ text: r.fieldErrors?.csv ?? r.error, error: true });
    setImportMsg({
      text: `Imported ${r.data.imported} ticket${r.data.imported === 1 ? "" : "s"}.`,
      error: r.data.errors.length > 0,
      lines: r.data.errors.map((x) => `Line ${x.line}: ${x.message}`),
    });
    if (!r.data.errors.length) setCsv("");
    router.refresh();
  }

  async function startRun() {
    setRunMsg(undefined);
    const r = await startEvalRunAction({});
    if (!r.ok) return setRunMsg({ text: r.error, error: true });
    setRunMsg({ text: "Running. Results show here when it's done." });
    router.refresh();
  }

  return (
    <div className="grid gap-10">
      <section className="grid gap-3" aria-label="Runs">
        <div className="flex flex-wrap items-center gap-3">
          <Heading>Runs</Heading>
          <span className="text-muted-foreground text-sm" data-testid="eval-counts">
            {kept} of {view.targets.questions} questions kept · {view.tickets.length} of {view.targets.tickets} tickets
          </span>
          <Button
            type="button"
            className="ml-auto"
            disabled={!view.aiActive || running}
            onClick={() => void startRun()}
            data-testid="eval-run"
          >
            {running && <Loader2 className="size-4 animate-spin" aria-hidden />}
            {running ? "Running…" : "Run evaluation"}
          </Button>
        </div>
        {!view.aiActive && <Message text="Turn AI on in Admin → AI to run the evaluation." />}
        {(running || runMsg?.error) && <Message text={runMsg?.text} error={runMsg?.error} />}
        <p className="text-muted-foreground text-sm">
          The target is the right page in the top 5 for at least 85% of the questions. A run uses Claude for Ask&apos;s
          answers, so it costs a little (shown per run).
        </p>
        {view.runs.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-sm" data-testid="eval-runs">
              <thead className="text-muted-foreground border-b text-xs">
                <tr>
                  <th className="py-1.5 pr-3 font-medium">Started</th>
                  <th className="py-1.5 pr-3 font-medium">By</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Questions</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Top 1</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Top 5</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Ask cites it</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Tickets: top 5</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Cost</th>
                  <th className="py-1.5 font-medium"></th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {view.runs.map((r) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="py-1.5 pr-3">{when(r.startedAt)}</td>
                    <td className="py-1.5 pr-3">{r.by}</td>
                    <td className="py-1.5 pr-3 text-right">{r.questions}</td>
                    <td className="py-1.5 pr-3 text-right">{pct(r.hitAt1)}</td>
                    <td
                      className={cn(
                        "py-1.5 pr-3 text-right font-medium",
                        r.hitAt5 != null && r.hitAt5 < 0.85 && "text-warning",
                      )}
                    >
                      {pct(r.hitAt5)}
                    </td>
                    <td className="py-1.5 pr-3 text-right">{pct(r.citedRight)}</td>
                    <td className="py-1.5 pr-3 text-right">{pct(r.ticketHitAt5)}</td>
                    <td className="py-1.5 pr-3 text-right">${r.costUsd.toFixed(2)}</td>
                    <td className="py-1.5">
                      {r.status === "DONE" ? (
                        <Link href={`/reports/evaluation/${r.id}`} className="text-primary hover:underline">
                          Results
                        </Link>
                      ) : r.status === "FAILED" ? (
                        <span className="text-danger" title={r.error ?? undefined}>
                          Failed
                        </span>
                      ) : (
                        <span className="text-muted-foreground">Running</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="grid gap-4" aria-label="Questions">
        <Heading>Questions</Heading>
        <div className="bg-muted/40 grid gap-3 rounded-lg border p-4">
          <p className="text-sm">
            <span className="font-medium">Draft questions:</span> Claude reads each published page in a book and writes
            questions as an employee would ask them, without copying the title. Sensitive pages are never sent. Review
            every one before keeping it.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-xs">
              <span className="text-muted-foreground">Book</span>
              <select
                className="border-input bg-background h-9 rounded-md border px-3 text-sm"
                value={bookId}
                onChange={(e) => setBookId(e.target.value)}
              >
                <option value="">Pick a book…</option>
                {view.books.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs">
              <span className="text-muted-foreground">Per page</span>
              <select
                className="border-input bg-background h-9 rounded-md border px-3 text-sm"
                value={perPage}
                onChange={(e) => setPerPage(e.target.value)}
              >
                {["1", "2", "3"].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <Button type="button" disabled={!bookId || drafting || !view.aiActive} onClick={() => void draft()}>
              {drafting && <Loader2 className="size-4 animate-spin" aria-hidden />}
              Draft questions
            </Button>
          </div>
          <Message text={draftMsg?.text} error={draftMsg?.error} />
        </div>

        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Show questions">
          {(
            [
              ["DRAFT", `To review (${toReview.length})`],
              ["KEPT", `Kept (${kept})`],
              ["REJECTED", `Rejected (${view.questions.filter((q) => q.status === "REJECTED").length})`],
            ] as const
          ).map(([s, label]) => (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={tab === s}
              className={cn("rounded-md px-3 py-1 text-sm", tab === s ? "bg-accent font-medium" : "hover:bg-accent/60")}
              onClick={() => setTab(s)}
            >
              {label}
            </button>
          ))}
          {tab === "DRAFT" && toReview.length > 1 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={busy}
              onClick={() => void keepAll()}
            >
              Keep all {toReview.length}
            </Button>
          )}
        </div>
        {shown.length === 0 ? (
          <p className="text-muted-foreground text-sm">Nothing here.</p>
        ) : (
          <ul className="grid gap-2">
            {shown.map((q) => (
              <QuestionRow key={`${q.id}:${q.status}:${q.question}`} q={q} onDone={() => router.refresh()} />
            ))}
          </ul>
        )}

        <form className="grid gap-2 rounded-lg border p-3" onSubmit={(e) => void add(e)} aria-label="Add a question">
          <p className="text-sm font-medium">Add a question</p>
          <Input
            value={newQ.question}
            onChange={(e) => setNewQ({ ...newQ, question: e.target.value })}
            placeholder="How do I…"
            aria-label="New question"
          />
          <Input
            value={newQ.page}
            onChange={(e) => setNewQ({ ...newQ, page: e.target.value })}
            placeholder="The page that answers it: its address or exact title"
            aria-label="New question's page"
          />
          <div>
            <Button type="submit" size="sm" disabled={busy}>
              Add
            </Button>
          </div>
          <Message text={addMsg?.text} error={addMsg?.error} />
        </form>
      </section>

      <section className="grid gap-4" aria-label="Tickets">
        <Heading>Past tickets</Heading>
        <form className="grid gap-2" onSubmit={(e) => void importTickets(e)}>
          <p className="text-muted-foreground text-sm">
            Paste rows from a spreadsheet or choose a CSV file. Columns: title, description, how it was fixed, the page
            that covers it (its address or exact title; optional), and a reference such as the NinjaOne ticket number
            (optional). A header row is fine.
          </p>
          <Textarea
            value={csv}
            onChange={(e) => setCsv(e.target.value)}
            rows={6}
            aria-label="Tickets as CSV"
            className="font-mono text-xs"
            placeholder={"title,description,resolution,page,ref\nScanner won't connect,…,…,…,T-1042"}
          />
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="file"
              accept=".csv,.tsv,.txt,text/csv"
              aria-label="CSV file"
              className="text-sm"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setCsv(await f.text());
              }}
            />
            <Button type="submit" size="sm" disabled={busy || !csv.trim()}>
              Import tickets
            </Button>
          </div>
          {importMsg && (
            <div className="grid gap-0.5" data-testid="eval-import-result">
              <Message text={importMsg.text} error={importMsg.error && !importMsg.lines?.length} />
              {importMsg.lines?.map((l) => (
                <p key={l} className="text-danger text-xs">
                  {l}
                </p>
              ))}
            </div>
          )}
        </form>
        {view.tickets.length > 0 && (
          <ul className="grid gap-1 text-sm" data-testid="eval-tickets">
            {view.tickets.map((t) => (
              <li key={t.id} className="flex items-start gap-3 border-b py-1.5 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {t.title}
                    {t.externalRef && <span className="text-muted-foreground font-normal"> · {t.externalRef}</span>}
                  </p>
                  <p className="text-muted-foreground truncate text-xs">Fixed: {t.resolution}</p>
                </div>
                <span className="text-muted-foreground shrink-0 text-xs">
                  {t.expectedPage ? (
                    <a href={t.expectedPage.url} className="underline">
                      {t.expectedPage.title}
                    </a>
                  ) : (
                    "no page"
                  )}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 shrink-0 px-2 text-xs"
                  onClick={async () => {
                    await deleteEvalTicketAction({ id: t.id });
                    router.refresh();
                  }}
                >
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
