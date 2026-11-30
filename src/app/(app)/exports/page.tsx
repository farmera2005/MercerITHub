import type { Metadata } from "next";
import { Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EXPORT_TTL_DAYS, listMyExports } from "@/features/docs/export/jobs";
import { RefreshWhilePending } from "@/features/docs/export/refresh-while-pending";
import { formatBytes, formatDateTime } from "@/lib/format";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Exports" };

const STATUS = {
  QUEUED: { label: "Queued", variant: "outline" as const },
  RUNNING: { label: "Building…", variant: "outline" as const },
  DONE: { label: "Ready", variant: "secondary" as const },
  FAILED: { label: "Failed", variant: "destructive" as const },
};
const FORMAT = { MARKDOWN: "Markdown (.zip)", HTML: "Web page", PDF: "PDF" };

/** The signed-in user's background exports (book exports), with download links while they last. */
export default async function ExportsPage() {
  const actor = await requireActor();
  const jobs = await listMyExports(actor);
  const now = new Date();
  return (
    <main className="mx-auto grid w-full max-w-4xl gap-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Exports</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Book exports are built in the background. Downloads are kept for {EXPORT_TTL_DAYS} days and only you can open
          them.
        </p>
      </div>
      <RefreshWhilePending pending={jobs.some((j) => j.status === "QUEUED" || j.status === "RUNNING")} />
      {jobs.length === 0 ? (
        <p className="text-muted-foreground">No exports yet. Use Export on a book to start one.</p>
      ) : (
        <Table data-testid="exports">
          <TableHeader>
            <TableRow>
              <TableHead>What</TableHead>
              <TableHead>Format</TableHead>
              <TableHead>Requested</TableHead>
              <TableHead>Status</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {jobs.map((j) => {
              const a = j.attachment;
              const available = j.status === "DONE" && a && !a.deletedAt && (!a.expiresAt || a.expiresAt > now);
              return (
                <TableRow key={j.id} data-testid="export-row">
                  <TableCell className="font-medium">{j.title}</TableCell>
                  <TableCell>{FORMAT[j.format]}</TableCell>
                  <TableCell>{formatDateTime(j.createdAt)}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS[j.status].variant}>{STATUS[j.status].label}</Badge>
                    {j.status === "FAILED" && j.error && (
                      <p className="text-muted-foreground mt-1 max-w-64 text-xs">{j.error}</p>
                    )}
                    {j.status === "DONE" && !available && <p className="text-muted-foreground mt-1 text-xs">Expired</p>}
                  </TableCell>
                  <TableCell className="text-right">
                    {available && (
                      <a
                        href={`/api/files/${a.id}`}
                        className="text-primary inline-flex items-center gap-1 text-sm hover:underline"
                      >
                        <Download className="size-4" aria-hidden /> {a.filename}
                        <span className="text-muted-foreground text-xs">({formatBytes(Number(a.sizeBytes))})</span>
                      </a>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </main>
  );
}
