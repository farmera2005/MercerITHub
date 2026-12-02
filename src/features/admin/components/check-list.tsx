import { AlertTriangle, Check as CheckIcon, X } from "lucide-react";

export type CheckRow = { label: string; status: "ok" | "warn" | "fail"; detail?: string };

/** The result of a connection check (Admin → Active Directory, Admin → AI): one line per check. */
export function CheckList({ rows, testId }: { rows: CheckRow[]; testId: string }) {
  return (
    <ul className="grid gap-1.5 text-sm" data-testid={testId}>
      {rows.map((c, i) => (
        <li key={`${c.label}-${i}`} className="flex items-start gap-2" data-status={c.status}>
          {c.status === "ok" ? (
            <CheckIcon className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />
          ) : c.status === "warn" ? (
            <AlertTriangle className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
          ) : (
            <X className="text-danger mt-0.5 size-4 shrink-0" aria-hidden />
          )}
          <span>
            {c.label}
            {c.detail && <span className="text-muted-foreground block text-xs">{c.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
