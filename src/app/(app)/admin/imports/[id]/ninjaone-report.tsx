import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { RefreshWhilePending } from "@/features/docs/export/refresh-while-pending";
import type { NinjaOneJobDetails, NinjaOneJobStats } from "@/features/integrations/ninjaone/service";
import type { SyncCounts } from "@/features/integrations/ninjaone/sync";
import type { getImportJob } from "@/features/integrations/bookstack/jobs";
import { formatDateTime } from "@/lib/format";
import { IMPORT_STATUS } from "../import-status";

const ROWS: Array<[keyof SyncCounts, string]> = [
  ["seen", "Tickets on the board"],
  ["created", "Brought over"],
  ["updated", "Updated"],
  ["unchanged", "Unchanged"],
  ["skipped", "Skipped (before the date chosen, or deleted here)"],
  ["failed", "Failed"],
  ["gone", "Gone from NinjaOne since"],
  ["comments", "Comments added"],
  ["people", "People added"],
];

/** The report of a NinjaOne import job (decision 45). */
export function NinjaOneReport({ job }: { job: Awaited<ReturnType<typeof getImportJob>> }) {
  const stats = (job.stats ?? {}) as NinjaOneJobStats;
  const warnings = ((job.warnings ?? null) as NinjaOneJobDetails | null)?.warnings ?? [];
  const options = job.options as { url?: string; boardId?: number; since?: string };
  const running = job.status === "QUEUED" || job.status === "RUNNING";
  return (
    <div className="grid gap-6" data-testid="import-report">
      <RefreshWhilePending pending={running} />
      <div>
        <Link href="/admin/imports" className="text-muted-foreground text-sm hover:underline">
          ← Imports
        </Link>
        <h1 className="mt-1 flex items-center gap-2 text-xl font-semibold">
          NinjaOne tickets from {options.url}
          <Badge variant={IMPORT_STATUS[job.status].variant} data-testid="import-status">
            {IMPORT_STATUS[job.status].label}
          </Badge>
        </h1>
        <p className="text-muted-foreground text-sm">
          Started {formatDateTime(job.createdAt)} by {job.startedBy.name}
          {job.finishedAt && ` · finished ${formatDateTime(job.finishedAt)}`}
          {options.since ? ` · created on or after ${options.since}` : " · the whole history"}
          {stats.requests ? ` · ${stats.requests} API requests` : ""}
        </p>
      </div>
      {running && stats.progress && (
        <p className="text-sm" role="status">
          {stats.progress.phase}… {stats.progress.total > 1 && `${stats.progress.done} of ${stats.progress.total}`}
        </p>
      )}
      {job.error && <p className="text-destructive text-sm">{job.error}</p>}
      {stats.counts && (
        <Table data-testid="import-counts" className="max-w-xl">
          <TableBody>
            {ROWS.map(([k, label]) => (
              <TableRow key={k} data-row={k}>
                <TableCell>{label}</TableCell>
                <TableCell className="text-right">{stats.counts![k]}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {!running && (
        <section className="grid gap-2">
          <h2 className="font-medium">Warnings ({warnings.length})</h2>
          {warnings.length === 0 ? (
            <p className="text-muted-foreground text-sm">None.</p>
          ) : (
            <ul className="grid gap-1 text-sm" data-testid="import-warnings">
              {warnings.map((w, i) => (
                <li key={i}>
                  {w.sourceId && w.type !== "person" && <span className="font-medium">NinjaOne #{w.sourceId}: </span>}
                  {w.message}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <p className="text-muted-foreground text-sm">
        Brought-over tickets show <strong>NinjaOne #</strong> and a link back on the ticket page.{" "}
        <Link href="/admin/ninjaone" className="text-primary hover:underline">
          Admin → NinjaOne
        </Link>
      </p>
    </div>
  );
}
