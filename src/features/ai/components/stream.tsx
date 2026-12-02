"use client";

import { ThumbsDown, ThumbsUp } from "lucide-react";
import { cn } from "@/lib/utils";

/** Client helpers shared by Ask the docs and the ticket panel: the event stream and cited text. */

export interface StreamCitation {
  n: number;
  kind?: "page" | "ticket";
  title: string;
  section: string;
  url: string;
  quote: string;
}
export interface Block {
  text: string;
  cites: number[];
}

/** Reads "event:/data:" pairs from a server-sent-events body. */
export async function* events(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.+)$/m.exec(raw)?.[1];
      const data = /^data: (.+)$/m.exec(raw)?.[1];
      if (event && data) yield { event, data: JSON.parse(data) as Record<string, unknown> };
    }
  }
}

function at(blocks: Block[], index: number) {
  const next = [...blocks];
  while (next.length <= index) next.push({ text: "", cites: [] });
  return next;
}

/** Text arriving for content block `index`. */
export function addText(blocks: Block[], index: number, text: string): Block[] {
  const next = at(blocks, index);
  next[index] = { ...next[index]!, text: next[index]!.text + text };
  return next;
}

/** A citation on content block `index`. */
export function addCite(blocks: Block[], index: number, n: number): Block[] {
  const next = at(blocks, index);
  const b = next[index]!;
  if (!b.cites.includes(n)) next[index] = { ...b, cites: [...b.cites, n] };
  return next;
}

export const addCitation = (list: StreamCitation[], c: StreamCitation) =>
  list.some((x) => x.n === c.n) ? list : [...list, c];

/** Text with numbered citation markers right after the cited words. */
export function CitedText({
  blocks,
  citations,
  streaming,
  testid,
}: {
  blocks: Block[];
  citations: StreamCitation[];
  streaming?: boolean;
  testid?: string;
}) {
  return (
    <div className="text-sm leading-relaxed whitespace-pre-wrap" data-testid={testid}>
      {blocks.map((b, i) => {
        // Markers go before any trailing line break.
        const body = b.text.trimEnd();
        return (
          <span key={i}>
            {body}
            {b.cites.map((n) => {
              const c = citations.find((x) => x.n === n);
              return c ? (
                <a
                  key={n}
                  href={c.url}
                  className="text-primary ml-0.5 align-super text-[0.7rem] font-medium hover:underline"
                  title={`${c.title}${c.section ? ` › ${c.section}` : ""}`}
                  data-testid="citation"
                >
                  [{n}]
                </a>
              ) : null;
            })}
            {b.text.slice(body.length)}
          </span>
        );
      })}
      {streaming && <span className="bg-foreground/60 ml-0.5 inline-block h-4 w-1.5 animate-pulse" />}
    </div>
  );
}

/** The numbered sources under a cited text. */
export function SourceList({ citations }: { citations: StreamCitation[] }) {
  if (!citations.length) return null;
  return (
    <ol className="text-muted-foreground grid gap-0.5 text-xs" aria-label="Sources">
      {[...citations]
        .sort((a, b) => a.n - b.n)
        .map((c) => (
          <li key={c.n}>
            [{c.n}]{" "}
            <a href={c.url} className="hover:underline">
              {c.title}
              {c.section ? ` › ${c.section}` : ""}
            </a>
          </li>
        ))}
    </ol>
  );
}

export type FeedbackValue = "HELPFUL" | "NOT_HELPFUL";

/** Helpful / Not helpful buttons. */
export function FeedbackButtons({
  value,
  onRate,
}: {
  value?: FeedbackValue | null;
  onRate: (f: FeedbackValue) => void;
}) {
  return (
    <>
      {(["HELPFUL", "NOT_HELPFUL"] as const).map((f) => (
        <button
          key={f}
          type="button"
          aria-label={f === "HELPFUL" ? "Helpful" : "Not helpful"}
          aria-pressed={value === f}
          className={cn("hover:text-foreground rounded p-1", value === f && "text-foreground bg-background")}
          onClick={() => onRate(f)}
        >
          {f === "HELPFUL" ? <ThumbsUp className="size-3.5" /> : <ThumbsDown className="size-3.5" />}
        </button>
      ))}
    </>
  );
}
