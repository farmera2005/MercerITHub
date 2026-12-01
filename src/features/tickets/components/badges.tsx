import { AlertTriangle, CheckCircle2, Clock, PauseCircle } from "lucide-react";
import type { Priority, TicketStatus } from "@/generated/prisma/enums";
import { cn } from "@/lib/utils";
import { STATUS_LABELS } from "../state-machines";

/** Small, shared pieces of ticket UI (server-safe: no hooks). */

const STATUS_STYLE: Partial<Record<TicketStatus, string>> = {
  NEW: "bg-info-muted text-info border-info/30",
  ASSIGNED: "bg-info-muted text-info border-info/30",
  IN_PROGRESS: "bg-primary/10 text-primary border-primary/30",
  FULFILLING: "bg-primary/10 text-primary border-primary/30",
  APPROVED: "bg-primary/10 text-primary border-primary/30",
  PENDING: "bg-warning-muted text-warning border-warning/30",
  AWAITING_APPROVAL: "bg-warning-muted text-warning border-warning/30",
  RESOLVED: "bg-muted text-foreground border-border",
  FULFILLED: "bg-muted text-foreground border-border",
  CLOSED: "bg-muted text-muted-foreground border-border",
  REJECTED: "bg-danger-muted text-danger border-danger/30",
  CANCELLED: "bg-muted text-muted-foreground border-border",
};

export function StatusBadge({ status, pendingReason }: { status: TicketStatus; pendingReason?: string | null }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        STATUS_STYLE[status] ?? "bg-muted",
      )}
      data-testid="status"
    >
      {STATUS_LABELS[status]}
      {status === "PENDING" && pendingReason && (
        <span className="ml-1 font-normal opacity-80">({pendingReason.toLowerCase()})</span>
      )}
    </span>
  );
}

const PRIORITY_STYLE: Record<Priority, string> = {
  P1: "bg-danger text-white border-danger",
  P2: "bg-danger-muted text-danger border-danger/40",
  P3: "bg-warning-muted text-warning border-warning/40",
  P4: "bg-muted text-foreground border-border",
  P5: "bg-muted text-muted-foreground border-border",
};

export function PriorityBadge({ priority }: { priority: Priority }) {
  return (
    <span
      className={cn(
        "inline-flex rounded border px-1.5 py-0.5 font-mono text-xs font-semibold",
        PRIORITY_STYLE[priority],
      )}
      data-testid="priority"
    >
      {priority}
    </span>
  );
}

/** "in 2 h", "3 h ago" (for SLA due times). */
export function relative(due: Date, now: Date): string {
  const diff = due.getTime() - now.getTime();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60_000);
  const text = m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

export interface ClockState {
  kind: "RESPONSE" | "RESOLUTION";
  dueAt: Date | null;
  metAt: Date | null;
  pausedAt: Date | null;
  breachedAt: Date | null;
}

/** One SLA clock in a word or two, with a colour: met, paused, due, overdue. */
export function SlaBadge({ clock, now, compact = false }: { clock: ClockState; now: Date; compact?: boolean }) {
  const label = clock.kind === "RESPONSE" ? "Response" : "Resolution";
  let icon = <Clock className="size-3" aria-hidden />;
  let text: string;
  let style = "text-muted-foreground";
  if (clock.metAt) {
    icon = <CheckCircle2 className="size-3" aria-hidden />;
    text = clock.breachedAt ? "met late" : "met";
    style = clock.breachedAt ? "text-danger" : "text-primary";
  } else if (clock.pausedAt) {
    icon = <PauseCircle className="size-3" aria-hidden />;
    text = "paused";
    style = "text-warning";
  } else if (!clock.dueAt) {
    text = "best effort";
  } else if (clock.breachedAt || clock.dueAt <= now) {
    icon = <AlertTriangle className="size-3" aria-hidden />;
    text = `overdue ${relative(clock.dueAt, now).replace(" ago", "")}`;
    style = "text-danger font-medium";
  } else {
    text = `due ${relative(clock.dueAt, now)}`;
    if (clock.dueAt.getTime() - now.getTime() < 2 * 3600_000) style = "text-warning font-medium";
  }
  return (
    <span
      className={cn("inline-flex items-center gap-1 text-xs whitespace-nowrap", style)}
      data-testid={`sla-${clock.kind.toLowerCase()}`}
    >
      {icon}
      {compact ? text : `${label} ${text}`}
    </span>
  );
}

/** The clock that matters now: the response until it's met, then the resolution. */
export function currentClock(slas: ClockState[]): ClockState | undefined {
  const response = slas.find((s) => s.kind === "RESPONSE");
  const resolution = slas.find((s) => s.kind === "RESOLUTION");
  return response && !response.metAt ? response : resolution;
}
