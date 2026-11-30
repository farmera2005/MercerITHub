import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RefreshWhilePending } from "@/features/docs/export/refresh-while-pending";
import { listImportJobs, type ImportJobStats } from "@/features/integrations/bookstack/jobs";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";
import { IMPORT_STATUS } from "./import-status";
import { StartImportForm } from "./start-form";

export const metadata: Metadata = { title: "Imports" };

export default async function ImportsPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.imports")) notFound();
  const jobs = await listImportJobs(actor);
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">BookStack import</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          Copies shelves, books, chapters and pages (with images, attachments, tags and links) from BookStack.
          Re-running it updates what changed and never creates duplicates. Start with a dry run and read its report.
        </p>
      </div>
      <StartImportForm />
      <RefreshWhilePending pending={jobs.some((j) => j.status === "QUEUED" || j.status === "RUNNING")} />
      {jobs.length > 0 && (
        <Table data-testid="import-jobs">
          <TableHeader>
            <TableRow>
              <TableHead>Started</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Mode</TableHead>
              <TableHead>Status</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {jobs.map((j) => {
              const stats = (j.stats ?? {}) as ImportJobStats;
              return (
                <TableRow key={j.id}>
                  <TableCell>
                    {formatDateTime(j.createdAt)}
                    <div className="text-muted-foreground text-xs">by {j.startedBy.name}</div>
                  </TableCell>
                  <TableCell className="text-sm">{(j.options as { baseUrl?: string }).baseUrl}</TableCell>
                  <TableCell>{j.dryRun ? "Dry run" : "Import"}</TableCell>
                  <TableCell>
                    <Badge variant={IMPORT_STATUS[j.status].variant}>{IMPORT_STATUS[j.status].label}</Badge>
                    {j.status === "RUNNING" && stats.progress && (
                      <div className="text-muted-foreground mt-1 text-xs">
                        {stats.progress.phase}{" "}
                        {stats.progress.total > 1 ? `${stats.progress.done}/${stats.progress.total}` : ""}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Link href={`/admin/imports/${j.id}`} className="text-primary text-sm hover:underline">
                      Report
                    </Link>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
