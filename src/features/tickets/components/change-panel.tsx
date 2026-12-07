import Link from "next/link";
import { Ban, CalendarClock, Pencil, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { TicketStatus } from "@/generated/prisma/enums";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CHANGE_TYPE_LABELS, RISK_LABELS } from "../change-rules";
import type { ChangeView } from "../service/changes";
import { STATUS_LABELS } from "../state-machines";

const OUTCOME = { SUCCESSFUL: "Successful", FAILED: "Failed", BACKED_OUT: "Backed out" } as const;

function Block({ label, text, testId }: { label: string; text: string | null; testId?: string }) {
  if (!text) return null;
  return (
    <div data-testid={testId}>
      <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">{label}</h3>
      <p className="text-sm whitespace-pre-wrap">{text}</p>
    </div>
  );
}

/** What runs into a change's window: other changes and blackout windows (proposal I). */
export function ConflictList({ conflicts }: { conflicts: ChangeView["conflicts"] }) {
  if (!conflicts.length) return null;
  return (
    <ul className="grid gap-1.5" data-testid="change-conflicts" aria-label="Conflicts">
      {conflicts.map((c, i) => (
        <li
          key={i}
          className={cn(
            "flex items-start gap-2 rounded-md border p-2 text-sm",
            c.blocking ? "border-danger/50 bg-danger-muted/40" : "border-warning/50 bg-warning-muted/40",
          )}
        >
          {c.blocking ? (
            <Ban className="text-danger mt-0.5 size-4 shrink-0" aria-hidden />
          ) : (
            <TriangleAlert className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
          )}
          <span>
            {c.kind === "change" ? (
              <>
                Overlaps{" "}
                <Link href={`/tickets/${c.key}`} className="font-mono text-xs underline">
                  {c.key}
                </Link>{" "}
                {c.title}
              </>
            ) : (
              <>
                In the blackout window <strong>{c.title}</strong>
              </>
            )}{" "}
            <span className="text-muted-foreground text-xs">
              ({formatDateTime(c.start)} – {formatDateTime(c.end)}; {c.detail})
            </span>
            {c.blocking && (
              <span className="text-danger block text-xs">
                No Normal or Standard change may be scheduled in it: move the window.
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A change's record on its page (PLAN.md §13.2 "Changes"). */
export function ChangePanel({
  changeKey,
  status,
  view,
  canEdit,
}: {
  changeKey: string;
  status: TicketStatus;
  view: ChangeView;
  canEdit: boolean;
}) {
  const locked = status === "AWAITING_APPROVAL" || status === "SCHEDULED";
  return (
    <section className="grid gap-4 rounded-lg border p-4" aria-label="Change" data-testid="change">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium" data-testid="change-type">
          {CHANGE_TYPE_LABELS[view.changeType]} change
        </span>
        {view.template && <span className="text-muted-foreground">from “{view.template.name}”</span>}
        {view.riskLevel && (
          <span
            className={cn(
              "rounded px-1.5 py-0.5 text-xs font-medium",
              view.riskLevel === "HIGH"
                ? "bg-danger-muted text-danger"
                : view.riskLevel === "MEDIUM"
                  ? "bg-warning-muted text-warning"
                  : "bg-muted",
            )}
            data-testid="change-risk"
          >
            {RISK_LABELS[view.riskLevel]} risk{view.riskScore !== null && ` (${view.riskScore})`}
          </span>
        )}
        {!view.riskLevel && <span className="text-muted-foreground text-xs">Risk not assessed yet</span>}
        {view.outcome && (
          <span className="text-xs font-medium" data-testid="change-outcome">
            Outcome: {OUTCOME[view.outcome]}
          </span>
        )}
        {canEdit && view.editable && (
          <Button asChild size="sm" variant="outline" className="ml-auto">
            <Link href={`/changes/${changeKey}/edit`}>
              <Pencil className="size-3.5" aria-hidden /> Edit
            </Link>
          </Button>
        )}
        {canEdit && locked && (
          <span className="text-muted-foreground ml-auto text-xs">
            To change it, move it back to Assessment (it needs approving again).
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="change-window">
        <CalendarClock className="text-muted-foreground size-4" aria-hidden />
        {view.plannedStart && view.plannedEnd ? (
          <span>
            {formatDateTime(view.plannedStart)} – {formatDateTime(view.plannedEnd)}
          </span>
        ) : (
          <span className="text-muted-foreground">No window yet.</span>
        )}
        {view.actualStart && (
          <span className="text-muted-foreground text-xs">
            · started {formatDateTime(view.actualStart)}
            {view.actualEnd && <>, ended {formatDateTime(view.actualEnd)}</>}
          </span>
        )}
      </div>
      <ConflictList conflicts={view.conflicts} />

      <div className="grid gap-3 sm:grid-cols-2">
        <Block label="Why" text={view.reason} />
        <Block label="Impact" text={view.impact} />
        <div>
          <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Services</h3>
          <p className="text-sm">{view.services.map((s) => s.name).join(", ") || "None"}</p>
        </div>
        <div>
          <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Sites</h3>
          <p className="text-sm">{view.sites.map((s) => s.name).join(", ") || "None in particular"}</p>
        </div>
      </div>
      <Block label="Implementation plan" text={view.implementationPlan} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Block label="Test plan" text={view.testPlan} />
        <Block label="Backout plan" text={view.backoutPlan} />
      </div>
      {view.riskAnswers.length > 0 && (
        <details className="text-sm">
          <summary className="text-muted-foreground cursor-pointer text-xs">The risk answers</summary>
          <ul className="mt-1 grid gap-0.5">
            {view.riskAnswers.map((a) => (
              <li key={a.id}>
                {a.question} <span className="font-medium">{a.answer}</span>{" "}
                <span className="text-muted-foreground text-xs">({a.points})</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {view.pirRequired && !view.pirNotes && (
        <p className="text-muted-foreground text-xs">A review after it’s done is required before it closes.</p>
      )}
      <Block label="Review" text={view.pirNotes} testId="change-review" />

      {view.incidents.length > 0 && (
        <div className="grid gap-1 text-sm" data-testid="change-incidents">
          <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
            Incidents waiting on it ({view.incidents.length})
          </h3>
          <ul className="grid gap-0.5">
            {view.incidents.map((i) => (
              <li key={i.id}>
                <Link href={`/tickets/${i.key}`} className="font-mono text-xs underline">
                  {i.key}
                </Link>{" "}
                {i.title} <span className="text-muted-foreground text-xs">· {STATUS_LABELS[i.status]}</span>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">Their agents are told when the change ends.</p>
        </div>
      )}
    </section>
  );
}
