"use client";

import { Eye, Link2, Pencil, Scissors, Star, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { quickSearchAction } from "@/features/docs/search/actions";
import { cn } from "@/lib/utils";
import {
  addTimeEntryAction,
  deleteTimeEntryAction,
  linkPageAction,
  linkTicketsAction,
  presenceAction,
  rateTicketAction,
  splitCommentAction,
  unlinkPageAction,
  unlinkTicketsAction,
} from "../ticket-actions";
import { Select } from "./admin/ui";

/** "Lee is replying": who else has this ticket open (refreshed every 15 seconds). */
export function Presence({ ticketId, replying }: { ticketId: string; replying: boolean }) {
  const [others, setOthers] = useState<Array<{ name: string; replying: boolean }>>([]);
  useEffect(() => {
    let alive = true;
    const ping = async () => {
      const res = await presenceAction({ ticketId, replying });
      if (alive && res.ok) setOthers(res.data);
    };
    void ping();
    const timer = setInterval(ping, 15_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [ticketId, replying]);
  if (!others.length) return null;
  const writing = others.filter((o) => o.replying);
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm",
        writing.length ? "border-warning/50 bg-warning-muted text-warning" : "text-muted-foreground",
      )}
      data-testid="presence"
      role="status"
    >
      {writing.length ? <Pencil className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      {writing.length
        ? `${writing.map((o) => o.name).join(", ")} ${writing.length === 1 ? "is" : "are"} writing a reply.`
        : `${others.map((o) => o.name).join(", ")} also ${others.length === 1 ? "has" : "have"} this ticket open.`}
    </div>
  );
}

export interface LinkRow {
  id: string;
  kind: string;
  direction: "out" | "in";
  ticket: { key: string; title: string; status: string };
}

const KIND_LABEL: Record<string, [string, string]> = {
  RELATED: ["Related to", "Related to"],
  CAUSED_BY: ["Caused by", "Causes"],
  DUPLICATE_OF: ["Duplicate of", "Duplicated by"],
};

/** Linked tickets and the docs pages this ticket cites. */
export function LinksPanel({
  ticketId,
  links,
  parent,
  childTickets,
  pages,
  editable,
}: {
  ticketId: string;
  links: LinkRow[];
  parent: { key: string; title: string } | null;
  childTickets: Array<{ key: string; title: string }>;
  pages: Array<{ linkId: string; title: string; url: string }>;
  editable: boolean;
}) {
  const router = useRouter();
  const [key, setKey] = useState("");
  const [kind, setKind] = useState("RELATED");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Array<{ id: string; title: string; url: string; type: string }>>([]);
  const [error, setError] = useState<string>();

  async function addTicketLink() {
    setError(undefined);
    const r = await linkTicketsAction({ fromId: ticketId, to: key, kind: kind as "RELATED" });
    if (!r.ok) return setError(r.error);
    setKey("");
    router.refresh();
  }

  useEffect(() => {
    if (q.trim().length < 2) return;
    const timer = setTimeout(async () => {
      const r = await quickSearchAction({ q });
      if (r.ok)
        setResults(
          r.data.results
            .filter((x) => x.type === "page")
            .map((x) => ({ id: x.id, title: x.title, url: x.url, type: x.type })),
        );
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  return (
    <section className="grid gap-2 text-sm" aria-label="Links" data-testid="links">
      <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Linked tickets</h3>
      {parent && (
        <p>
          Part of{" "}
          <Link className="underline" href={`/tickets/${parent.key}`}>
            {parent.key}
          </Link>{" "}
          {parent.title}
        </p>
      )}
      {childTickets.map((c) => (
        <p key={c.key}>
          Includes{" "}
          <Link className="underline" href={`/tickets/${c.key}`}>
            {c.key}
          </Link>{" "}
          {c.title}
        </p>
      ))}
      {links.length === 0 && !parent && childTickets.length === 0 && <p className="text-muted-foreground">None.</p>}
      <ul className="grid gap-1">
        {links.map((l) => (
          <li key={l.id} className="flex items-start justify-between gap-2">
            <span>
              <span className="text-muted-foreground">
                {KIND_LABEL[l.kind]?.[l.direction === "out" ? 0 : 1] ?? l.kind}{" "}
              </span>
              <Link className="font-mono text-xs underline" href={`/tickets/${l.ticket.key}`}>
                {l.ticket.key}
              </Link>{" "}
              {l.ticket.title}
            </span>
            {editable && (
              <button
                type="button"
                aria-label="Remove link"
                className="text-muted-foreground hover:text-foreground"
                onClick={async () => {
                  await unlinkTicketsAction({ fromId: ticketId, linkId: l.id });
                  router.refresh();
                }}
              >
                <X className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {editable && (
        <div className="flex gap-1">
          <Select aria-label="Link type" className="h-8 w-32" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="RELATED">Related</option>
            <option value="CAUSED_BY">Caused by</option>
            <option value="PARENT_OF">Includes</option>
          </Select>
          <Input
            aria-label="Ticket to link"
            className="h-8"
            placeholder="INC-000123"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8"
            disabled={!key.trim()}
            onClick={addTicketLink}
          >
            Link
          </Button>
        </div>
      )}

      <h3 className="text-muted-foreground mt-2 text-xs font-semibold tracking-wide uppercase">Cites docs</h3>
      {pages.length === 0 && <p className="text-muted-foreground">No pages yet.</p>}
      <ul className="grid gap-1">
        {pages.map((p) => (
          <li key={p.linkId} className="flex items-start justify-between gap-2">
            <Link className="underline" href={p.url}>
              {p.title}
            </Link>
            {editable && (
              <button
                type="button"
                aria-label="Remove page"
                className="text-muted-foreground hover:text-foreground"
                onClick={async () => {
                  await unlinkPageAction({ ticketId, linkId: p.linkId });
                  router.refresh();
                }}
              >
                <X className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {editable && (
        <div className="relative">
          <Input
            aria-label="Find a docs page"
            className="h-8"
            placeholder="Find a docs page…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {q.trim().length >= 2 && results.length > 0 && (
            <ul className="bg-popover absolute z-10 mt-1 grid w-full gap-0.5 rounded-md border p-1 shadow-md">
              {results.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className="hover:bg-accent w-full rounded px-2 py-1 text-left"
                    onClick={async () => {
                      const anchor = r.url.split("#")[1] ?? null;
                      const res = await linkPageAction({ ticketId, pageId: r.id, anchor });
                      if (!res.ok) setError(res.error);
                      setQ("");
                      router.refresh();
                    }}
                  >
                    <Link2 className="mr-1 inline size-3" aria-hidden />
                    {r.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error && <p className="text-destructive text-xs">{error}</p>}
    </section>
  );
}

export function TimePanel({
  ticketId,
  entries,
  me,
}: {
  ticketId: string;
  entries: Array<{
    id: string;
    minutes: number;
    note: string | null;
    workedOn: string;
    user: { id: string; name: string };
  }>;
  me: string;
}) {
  const router = useRouter();
  const [minutes, setMinutes] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const total = entries.reduce((s, e) => s + e.minutes, 0);
  return (
    <section className="grid gap-2 text-sm" aria-label="Time" data-testid="time">
      <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
        Time spent {total > 0 && `· ${Math.floor(total / 60)} h ${total % 60} min`}
      </h3>
      <ul className="grid gap-1">
        {entries.map((e) => (
          <li key={e.id} className="flex justify-between gap-2">
            <span>
              {e.minutes} min · {e.user.name}
              {e.note && <span className="text-muted-foreground"> · {e.note}</span>}
            </span>
            {e.user.id === me && (
              <button
                type="button"
                aria-label="Remove time"
                className="text-muted-foreground hover:text-foreground"
                onClick={async () => {
                  await deleteTimeEntryAction({ id: e.id });
                  router.refresh();
                }}
              >
                <X className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      <form
        method="post"
        className="flex gap-1"
        onSubmit={async (e) => {
          e.preventDefault();
          const res = await addTimeEntryAction({
            ticketId,
            minutes: Number(minutes),
            note: note || null,
            workedOn: new Date().toISOString().slice(0, 10),
          });
          if (!res.ok) return setError(res.error);
          setMinutes("");
          setNote("");
          router.refresh();
        }}
      >
        <Input
          aria-label="Minutes"
          type="number"
          min={1}
          max={1440}
          className="h-8 w-24"
          placeholder="min"
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
          required
        />
        <Input
          aria-label="What you did"
          className="h-8"
          placeholder="What you did (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <Button type="submit" size="sm" variant="outline" className="h-8">
          Add
        </Button>
      </form>
      {error && <p className="text-destructive text-xs">{error}</p>}
    </section>
  );
}

/** One-click CSAT, for the requester once the work is done. */
export function RateTicket({
  ticketId,
  score,
  suggested,
}: {
  ticketId: string;
  score: number | null;
  /** The stars picked in the email ("?rate=4"): sent with one more click, never by the link alone. */
  suggested?: number | null;
}) {
  const router = useRouter();
  const [hover, setHover] = useState(0);
  const [sent, setSent] = useState(score);
  const [picked, setPicked] = useState(score ? null : (suggested ?? null));
  const [error, setError] = useState<string>();
  async function send(n: number) {
    const res = await rateTicketAction({ ticketId, score: n });
    if (!res.ok) return setError(res.error);
    setSent(n);
    setPicked(null);
    router.refresh();
  }
  return (
    <div className="grid gap-1" data-testid="rate" id="rate">
      <span className="text-sm font-medium">{sent ? "Thanks for rating!" : "How did we do?"}</span>
      {picked && !sent && (
        <div className="flex items-center gap-2 text-sm">
          <span>
            You picked {picked} star{picked === 1 ? "" : "s"}.
          </span>
          <Button type="button" size="sm" onClick={() => send(picked)} data-testid="send-rating">
            Send my rating
          </Button>
        </div>
      )}
      <div className="flex gap-0.5" onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            aria-label={`${n} star${n === 1 ? "" : "s"}`}
            aria-pressed={sent === n}
            onMouseEnter={() => setHover(n)}
            onClick={() => send(n)}
          >
            <Star
              className={cn(
                "size-6",
                (hover || sent || picked || 0) >= n ? "fill-warning text-warning" : "text-muted-foreground",
              )}
            />
          </button>
        ))}
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** Agents: turn a reply that's really another problem into its own ticket. */
export function SplitButton({ commentId, suggestion }: { commentId: string; suggestion: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs"
      onClick={async () => {
        const title = window.prompt("Title for the new ticket", suggestion);
        if (!title) return;
        const res = await splitCommentAction({ commentId, title });
        if (res.ok) router.push(`/tickets/${res.data.key}`);
        else window.alert(res.error);
      }}
    >
      <Scissors className="size-3" aria-hidden /> Split into a new ticket
    </button>
  );
}
