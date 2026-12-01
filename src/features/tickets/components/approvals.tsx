"use client";

import { Check, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { decideApprovalAction, setTaskDoneAction } from "../ticket-actions";

/**
 * The decision on the approval page. The approval email's link only opens this page (behind
 * Microsoft sign-in); approving is this button (proposal C).
 */
export function ApprovalDecision({ approvalId, via }: { approvalId: string; via: "PORTAL" | "EMAIL" }) {
  const router = useRouter();
  const [comment, setComment] = useState("");
  const [pending, setPending] = useState<"APPROVED" | "REJECTED">();
  const [error, setError] = useState<string>();

  async function decide(decision: "APPROVED" | "REJECTED") {
    setPending(decision);
    setError(undefined);
    const res = await decideApprovalAction({ approvalId, decision, comment: comment || null, via });
    setPending(undefined);
    if (!res.ok) return setError(res.error);
    router.refresh();
  }

  return (
    <div className="grid gap-3 rounded-lg border p-4" data-testid="decision">
      <Textarea
        aria-label="Comment"
        rows={2}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder="A comment for the requester (needed to reject)"
      />
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex gap-2">
        <Button type="button" onClick={() => decide("APPROVED")} disabled={!!pending}>
          <Check aria-hidden /> {pending === "APPROVED" ? "Approving…" : "Approve"}
        </Button>
        <Button type="button" variant="outline" onClick={() => decide("REJECTED")} disabled={!!pending}>
          <X aria-hidden /> {pending === "REJECTED" ? "Rejecting…" : "Reject"}
        </Button>
      </div>
    </div>
  );
}

/** The fulfilment checklist on a request; agents tick tasks off. */
export function TaskChecklist({
  tasks,
  editable,
}: {
  tasks: Array<{ id: string; title: string; isDone: boolean; doneBy: string | null }>;
  editable: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string>();
  const [done, setDone] = useState<Record<string, boolean>>({});
  const isDone = (t: { id: string; isDone: boolean }) => done[t.id] ?? t.isDone;
  const left = tasks.filter((t) => !isDone(t)).length;
  return (
    <section className="grid gap-1.5 text-sm" aria-label="Checklist" data-testid="checklist">
      <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
        Checklist · {left === 0 ? "all done" : `${left} to do`}
      </h3>
      <ul className="grid gap-1">
        {tasks.map((t) => (
          <li key={t.id}>
            <label className={cn("flex items-start gap-2", isDone(t) && "text-muted-foreground line-through")}>
              <input
                type="checkbox"
                className="accent-primary mt-0.5 size-4"
                checked={isDone(t)}
                disabled={!editable || busy === t.id}
                onChange={async (e) => {
                  const value = e.target.checked;
                  setDone((d) => ({ ...d, [t.id]: value }));
                  setBusy(t.id);
                  const res = await setTaskDoneAction({ taskId: t.id, done: value });
                  setBusy(undefined);
                  if (!res.ok) setDone((d) => ({ ...d, [t.id]: !value }));
                  router.refresh();
                }}
              />
              <span>
                {t.title}
                {isDone(t) && t.doneBy && <span className="ml-1 text-xs no-underline">({t.doneBy})</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {editable && left === 0 && tasks.length > 0 && (
        <p className="text-primary text-xs">Everything&apos;s done: mark the request Fulfilled.</p>
      )}
    </section>
  );
}
