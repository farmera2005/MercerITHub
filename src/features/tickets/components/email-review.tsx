"use client";

import { Paperclip } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDateTime } from "@/lib/format";
import { reviewEmailAction } from "../ticket-actions";
import { FormError } from "./admin/ui";
import { PeoplePicker } from "./ticket-form";

type Person = { id: string; name: string; email: string };

export interface ReviewItem {
  id: string;
  from: string;
  sender: Person | null;
  subject: string;
  bodyHtml: string | null;
  reason: string | null;
  receivedAt: string;
  attachments: number;
  ticket: { key: string; title: string } | null;
}

/** One held email: what it is, why it's here, and the three ways out. */
function ReviewCard({ item }: { item: ReviewItem }) {
  const router = useRouter();
  const [mode, setMode] = useState<"ticket" | "reply" | null>(null);
  const [requester, setRequester] = useState<Person | null>(item.sender);
  const [ticket, setTicket] = useState(item.ticket?.key ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function run(input: Parameters<typeof reviewEmailAction>[0]) {
    setPending(true);
    setError(undefined);
    const res = await reviewEmailAction(input);
    setPending(false);
    if (!res.ok) return setError(res.error);
    router.refresh();
  }

  return (
    <li className="grid gap-3 rounded-lg border p-4" data-testid="review-item">
      <div className="grid gap-1">
        <div className="text-muted-foreground flex flex-wrap gap-x-2 text-xs">
          <span className="text-foreground font-medium">{item.from}</span>
          <span>{formatDateTime(item.receivedAt)}</span>
          {item.attachments > 0 && (
            <span className="inline-flex items-center gap-0.5">
              <Paperclip className="size-3" aria-hidden /> {item.attachments}
            </span>
          )}
        </div>
        <h2 className="font-medium">{item.subject || "(no subject)"}</h2>
        {item.reason && (
          <p className="text-warning text-xs" data-testid="review-reason">
            {item.reason}
            {item.ticket && <> ({item.ticket.key})</>}
          </p>
        )}
      </div>
      {item.bodyHtml && (
        <details className="text-sm">
          <summary className="text-muted-foreground cursor-pointer text-xs">The email</summary>
          <div
            className="rich-text bg-muted/40 mt-2 max-h-80 overflow-auto rounded p-3"
            dangerouslySetInnerHTML={{ __html: item.bodyHtml }}
          />
        </details>
      )}
      {mode === "ticket" && (
        <div className="grid gap-2">
          <span className="text-sm">Who is it from?</span>
          <PeoplePicker id={`rv-${item.id}-requester`} value={requester} onChange={setRequester} />
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={!requester || pending}
              onClick={() => requester && run({ action: "ticket", id: item.id, requesterId: requester.id })}
            >
              Make the ticket
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {mode === "reply" && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Ticket"
            className="w-40 font-mono"
            placeholder="INC-000123"
            value={ticket}
            onChange={(e) => setTicket(e.target.value)}
          />
          <Button
            type="button"
            size="sm"
            disabled={!ticket || pending}
            onClick={() => run({ action: "reply", id: item.id, ticket })}
          >
            Add to the ticket
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setMode(null)}>
            Cancel
          </Button>
        </div>
      )}
      {!mode && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => setMode("ticket")} disabled={pending}>
            New ticket
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setMode("reply")} disabled={pending}>
            Add to a ticket
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            disabled={pending}
            onClick={() => run({ action: "discard", id: item.id })}
          >
            Discard
          </Button>
        </div>
      )}
      <FormError error={error} />
    </li>
  );
}

export function EmailReviewList({ items }: { items: ReviewItem[] }) {
  if (!items.length) return <p className="text-muted-foreground text-sm">Nothing is waiting for review.</p>;
  return (
    <ul className="grid gap-3">
      {items.map((i) => (
        <ReviewCard key={i.id} item={i} />
      ))}
    </ul>
  );
}
