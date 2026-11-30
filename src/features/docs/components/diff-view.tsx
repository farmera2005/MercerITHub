import { cn } from "@/lib/utils";
import type { DiffRow } from "../content/diff";

const STYLE: Record<DiffRow["kind"], { left: string; right: string }> = {
  same: { left: "", right: "" },
  changed: { left: "bg-danger-muted/60", right: "bg-info-muted/60" },
  added: { left: "", right: "bg-info-muted/80" },
  removed: { left: "bg-danger-muted/80", right: "" },
};

/** Side-by-side revision diff. Rows come from diffDocs() and contain sanitized HTML. */
export function DiffView({
  rows,
  leftLabel,
  rightLabel,
  hideSame = false,
}: {
  rows: DiffRow[];
  leftLabel: string;
  rightLabel: string;
  hideSame?: boolean;
}) {
  const shown = hideSame ? rows.filter((r) => r.kind !== "same") : rows;
  return (
    <div className="grid gap-1" data-testid="diff">
      <div className="text-muted-foreground grid grid-cols-2 gap-4 text-sm font-medium">
        <div>{leftLabel}</div>
        <div>{rightLabel}</div>
      </div>
      {shown.length === 0 && <p className="text-muted-foreground text-sm">No differences.</p>}
      {shown.map((r, i) => (
        <div key={`${r.anchor}-${i}`} className="grid grid-cols-2 gap-4" data-kind={r.kind}>
          <div
            className={cn("doc-content doc-diff rounded px-2 py-1", STYLE[r.kind].left)}
            dangerouslySetInnerHTML={{ __html: r.left }}
          />
          <div
            className={cn("doc-content doc-diff rounded px-2 py-1", STYLE[r.kind].right)}
            dangerouslySetInnerHTML={{ __html: r.right }}
          />
        </div>
      ))}
    </div>
  );
}
