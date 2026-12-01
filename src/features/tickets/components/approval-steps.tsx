import { Check, Clock, Minus, X } from "lucide-react";
import type { ApprovalStatus } from "@/generated/prisma/enums";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type Step = {
  id: string;
  step: number;
  status: ApprovalStatus;
  who: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  comment: string | null;
  /** Set when the viewer may decide this step now: links to the approval page. */
  decideHref?: string | null;
};

const ICON = { PENDING: Clock, APPROVED: Check, REJECTED: X, CANCELLED: Minus, SKIPPED: Minus } as const;
const LABEL: Record<ApprovalStatus, string> = {
  PENDING: "Waiting",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CANCELLED: "Not needed",
  SKIPPED: "Skipped",
};

/** A request's approval chain, step by step (the ticket page and the approval page). */
export function ApprovalSteps({ steps }: { steps: Step[] }) {
  if (!steps.length) return null;
  return (
    <section className="grid gap-1.5 text-sm" aria-label="Approvals" data-testid="approvals">
      <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Approvals</h3>
      <ol className="grid gap-2">
        {steps.map((s) => {
          const Icon = ICON[s.status];
          return (
            <li key={s.id} className="flex items-start gap-2" data-status={s.status}>
              <Icon
                className={cn(
                  "mt-0.5 size-4 shrink-0",
                  s.status === "APPROVED" && "text-primary",
                  s.status === "REJECTED" && "text-danger",
                  s.status !== "APPROVED" && s.status !== "REJECTED" && "text-muted-foreground",
                )}
                aria-hidden
              />
              <span className="grid gap-0.5">
                <span>
                  <span className="font-medium">{LABEL[s.status]}</span>
                  {steps.length > 1 && <span className="text-muted-foreground"> · step {s.step}</span>} ·{" "}
                  {s.decidedBy ?? s.who}
                </span>
                {s.decidedAt && <span className="text-muted-foreground text-xs">{formatDateTime(s.decidedAt)}</span>}
                {s.comment && <span className="text-xs whitespace-pre-wrap">“{s.comment}”</span>}
                {s.decideHref && (
                  <a href={s.decideHref} className="text-primary text-xs font-medium underline">
                    Decide now
                  </a>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
