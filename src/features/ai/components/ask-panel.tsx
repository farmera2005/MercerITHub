"use client";

import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { rateAnswerAction } from "../actions";
import {
  addCitation,
  addCite,
  addText,
  CitedText,
  events,
  FeedbackButtons,
  SourceList,
  type Block,
  type StreamCitation,
} from "./stream";

type Citation = StreamCitation;
interface Turn {
  question: string;
  blocks: Block[];
  citations: Citation[];
  sources: Array<{ title: string; section: string; url: string }>;
  status: "asking" | "done" | "error";
  error?: string;
  covered?: boolean;
  questionId?: string;
  feedback?: "HELPFUL" | "NOT_HELPFUL";
}

const NOT_COVERED = "NOT COVERED";

function Answer({ turn }: { turn: Turn }) {
  const text = turn.blocks.map((b) => b.text).join("");
  if (turn.status === "done" && !turn.covered) {
    const why = text.replace(new RegExp(`^\\s*${NOT_COVERED}:?\\s*`), "").trim();
    return (
      <div className="grid gap-1" data-testid="ask-not-covered">
        <p className="font-medium">The docs don&apos;t cover this.</p>
        {why && <p className="text-muted-foreground text-sm">{why}</p>}
      </div>
    );
  }
  return (
    <CitedText
      blocks={turn.blocks}
      citations={turn.citations}
      streaming={turn.status === "asking"}
      testid="ask-answer"
    />
  );
}

/**
 * Ask the docs (PLAN.md §12.2), for IT staff: the answer streams in, citing the paragraphs it
 * comes from; follow-up questions keep the conversation.
 */
export function AskPanel({ question, autoStart = false }: { question: string; autoStart?: boolean }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [followUp, setFollowUp] = useState("");
  const abort = useRef<AbortController | null>(null);
  const started = useRef(false);
  const busy = turns.at(-1)?.status === "asking";

  const update = (fn: (t: Turn) => Turn) => setTurns((ts) => [...ts.slice(0, -1), fn(ts[ts.length - 1]!)]);

  async function run(q: string) {
    abort.current = new AbortController();
    setTurns((ts) => [...ts, { question: q, blocks: [], citations: [], sources: [], status: "asking" }]);
    try {
      const res = await fetch("/api/v1/ai/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: q, conversationId }),
        signal: abort.current.signal,
      });
      if (!res.ok || !res.body) {
        const problem = (await res.json().catch(() => ({}))) as { detail?: string; title?: string };
        update((t) => ({ ...t, status: "error", error: problem.detail ?? problem.title ?? "Couldn't ask." }));
        return;
      }
      for await (const { event, data } of events(res.body)) {
        if (event === "sources") update((t) => ({ ...t, sources: data.sources as Turn["sources"] }));
        else if (event === "text")
          update((t) => ({ ...t, blocks: addText(t.blocks, data.index as number, data.text as string) }));
        else if (event === "citation") {
          const c = data as unknown as Citation & { index: number };
          update((t) => ({
            ...t,
            blocks: addCite(t.blocks, c.index, c.n),
            citations: addCitation(t.citations, c),
          }));
        } else if (event === "done") {
          setConversationId(data.conversationId as string);
          update((t) => ({
            ...t,
            status: "done",
            covered: data.covered as boolean,
            questionId: data.questionId as string,
          }));
        } else if (event === "error") update((t) => ({ ...t, status: "error", error: data.message as string }));
      }
      update((t) => (t.status === "asking" ? { ...t, status: "error", error: "The answer stopped. Try again." } : t));
    } catch (err) {
      if ((err as Error).name === "AbortError") update((t) => ({ ...t, status: "error", error: "Stopped." }));
      else update((t) => ({ ...t, status: "error", error: "Couldn't reach IT Hub. Try again." }));
    }
  }

  useEffect(() => {
    if (autoStart && !started.current && question.trim()) {
      started.current = true;
      void run(question);
    }
    // Run once on mount when asked to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function rate(i: number, feedback: "HELPFUL" | "NOT_HELPFUL") {
    const t = turns[i];
    if (!t?.questionId) return;
    setTurns((ts) => ts.map((x, j) => (j === i ? { ...x, feedback } : x)));
    await rateAnswerAction({ questionId: t.questionId, feedback });
  }

  return (
    <section className="bg-muted/40 grid gap-4 rounded-lg border p-4" aria-label="Ask the docs" data-testid="ask-panel">
      {turns.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <Sparkles className="text-primary size-5" aria-hidden />
          <p className="text-sm">
            Ask the docs: <span className="font-medium">&ldquo;{question}&rdquo;</span>
          </p>
          <Button type="button" size="sm" onClick={() => void run(question)} data-testid="ask-start">
            Ask
          </Button>
        </div>
      ) : (
        turns.map((t, i) => (
          <div key={i} className="grid gap-2" data-testid="ask-turn">
            <p className="flex items-start gap-2 text-sm font-medium">
              <Sparkles className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />
              {t.question}
            </p>
            {t.status === "error" ? (
              <p className="text-danger text-sm" data-testid="ask-error">
                {t.error}
              </p>
            ) : (
              <Answer turn={t} />
            )}
            <SourceList citations={t.citations} />
            {t.status === "done" && !t.covered && t.sources.length > 0 && (
              <div className="text-xs">
                <p className="text-muted-foreground">Closest pages:</p>
                <ul className="grid gap-0.5">
                  {t.sources.slice(0, 5).map((s) => (
                    <li key={s.url}>
                      <a href={s.url} className="hover:underline">
                        {s.title}
                        {s.section ? ` › ${s.section}` : ""}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {t.status === "done" && (
              <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
                <span className="bg-background rounded border px-1.5 py-0.5">AI-generated from the docs</span>
                <span>Was this helpful?</span>
                <FeedbackButtons value={t.feedback} onRate={(f) => void rate(i, f)} />
              </div>
            )}
          </div>
        ))
      )}
      {busy && (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => abort.current?.abort()}>
            Stop
          </Button>
        </div>
      )}
      {turns.length > 0 && !busy && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!followUp.trim()) return;
            void run(followUp.trim());
            setFollowUp("");
          }}
        >
          <Input
            value={followUp}
            onChange={(e) => setFollowUp(e.target.value)}
            placeholder="Ask a follow-up…"
            aria-label="Follow-up question"
          />
          <Button type="submit" variant="outline">
            Ask
          </Button>
        </form>
      )}
    </section>
  );
}
