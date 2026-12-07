import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RefreshWhilePending } from "@/features/docs/export/refresh-while-pending";
import { getImportJob, type ImportJobDetails, type ImportJobStats } from "@/features/integrations/bookstack/jobs";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";
import { IMPORT_STATUS } from "../import-status";
import { NinjaOneReport } from "./ninjaone-report";

export const metadata: Metadata = { title: "Import report" };

const ROWS = ["shelves", "books", "chapters", "pages", "images", "attachments"] as const;

export default async function ImportReportPage({ params }: PageProps<"/admin/imports/[id]">) {
  const actor = await requireActor();
  if (!can(actor, "admin.imports")) notFound();
  const job = await getImportJob(actor, (await params).id).catch((err) => {
    if (err instanceof NotFoundError) notFound();
    throw err;
  });
  if (job.kind === "NINJAONE") return <NinjaOneReport job={job} />;
  const stats = (job.stats ?? {}) as ImportJobStats;
  const details = (job.warnings ?? null) as ImportJobDetails | null;
  const running = job.status === "QUEUED" || job.status === "RUNNING";
  const verb = job.dryRun ? "Would be" : "";
  return (
    <div className="grid gap-6" data-testid="import-report">
      <RefreshWhilePending pending={running} />
      <div>
        <Link href="/admin/imports" className="text-muted-foreground text-sm hover:underline">
          ← Imports
        </Link>
        <h1 className="mt-1 flex items-center gap-2 text-xl font-semibold">
          {job.dryRun ? "Dry run" : "Import"} from {(job.options as { baseUrl?: string }).baseUrl}
          <Badge variant={IMPORT_STATUS[job.status].variant} data-testid="import-status">
            {IMPORT_STATUS[job.status].label}
          </Badge>
        </h1>
        <p className="text-muted-foreground text-sm">
          Started {formatDateTime(job.createdAt)} by {job.startedBy.name}
          {job.finishedAt && ` · finished ${formatDateTime(job.finishedAt)}`}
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
        <Table data-testid="import-counts">
          <TableHeader>
            <TableRow>
              <TableHead />
              <TableHead className="text-right">
                {verb || "Created"}
                {verb && " created"}
              </TableHead>
              <TableHead className="text-right">
                {verb || "Updated"}
                {verb && " updated"}
              </TableHead>
              <TableHead className="text-right">Unchanged</TableHead>
              <TableHead className="text-right">Failed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ROWS.map((k) => (
              <TableRow key={k}>
                <TableCell className="capitalize">{k}</TableCell>
                <TableCell className="text-right">{stats.counts![k].created}</TableCell>
                <TableCell className="text-right">{stats.counts![k].updated}</TableCell>
                <TableCell className="text-right">{stats.counts![k].unchanged}</TableCell>
                <TableCell className="text-right">{stats.counts![k].failed}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {details && (
        <>
          {details.notes.length > 0 && (
            <section className="grid gap-2">
              <h2 className="font-medium">Notes</h2>
              <ul className="list-disc pl-6 text-sm">
                {details.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </section>
          )}
          <section className="grid gap-2">
            <h2 className="font-medium">Links that couldn&apos;t be resolved ({details.unresolvedLinks.length})</h2>
            {details.unresolvedLinks.length === 0 ? (
              <p className="text-muted-foreground text-sm">None.</p>
            ) : (
              <ul className="grid gap-1 text-sm">
                {details.unresolvedLinks.map((l, i) => (
                  <li key={i}>
                    <span className="font-medium">{l.page}</span>: <code className="text-xs">{l.href}</code>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="grid gap-2">
            <h2 className="font-medium">Warnings ({details.warnings.length})</h2>
            {details.warnings.length === 0 ? (
              <p className="text-muted-foreground text-sm">None.</p>
            ) : (
              <ul className="grid gap-1 text-sm" data-testid="import-warnings">
                {details.warnings.map((w, i) => (
                  <li key={i}>
                    {w.source && <span className="font-medium">{w.source}: </span>}
                    {w.message}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {details.missingInSource.length > 0 && (
            <section className="grid gap-2">
              <h2 className="font-medium">
                Imported before, now gone from BookStack ({details.missingInSource.length})
              </h2>
              <p className="text-muted-foreground text-sm">
                These were not deleted here. Delete them if they&apos;re no longer needed.
              </p>
              <ul className="grid gap-1 text-sm">
                {details.missingInSource.map((m, i) => (
                  <li key={i}>
                    {m.type}:{" "}
                    {m.url ? (
                      <Link href={m.url} className="text-primary hover:underline">
                        {m.name}
                      </Link>
                    ) : (
                      m.name
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
