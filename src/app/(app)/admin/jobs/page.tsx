import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { queueOverview, scheduleOverview } from "@/features/admin/jobs";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";
import { FailedJobButtons, RunNowButton } from "./job-buttons";

export const metadata: Metadata = { title: "Jobs" };

export default async function JobsPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.jobs")) notFound();
  const [queues, schedules] = await Promise.all([queueOverview(), scheduleOverview()]);
  return (
    <section className="grid gap-6">
      <div>
        <h1 className="text-xl font-semibold">Jobs</h1>
        <p className="text-muted-foreground text-sm">Background queues run by the worker container.</p>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Queue</TableHead>
            <TableHead>Waiting</TableHead>
            <TableHead>Active</TableHead>
            <TableHead>Delayed</TableHead>
            <TableHead>Failed</TableHead>
            <TableHead>Last completed</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {queues.map((q) => (
            <TableRow key={q.name}>
              <TableCell>
                <div className="font-medium">{q.name}</div>
                <div className="text-muted-foreground text-xs">{q.description}</div>
              </TableCell>
              <TableCell>{q.counts.waiting ?? 0}</TableCell>
              <TableCell>{q.counts.active ?? 0}</TableCell>
              <TableCell>{q.counts.delayed ?? 0}</TableCell>
              <TableCell>{q.counts.failed ? <Badge variant="destructive">{q.counts.failed}</Badge> : 0}</TableCell>
              <TableCell>{formatDateTime(q.lastCompletedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <div className="grid gap-2">
        <h2 className="font-medium">Scheduled jobs</h2>
        <Table>
          <TableBody>
            {schedules.map((s) => (
              <TableRow key={s.id}>
                <TableCell>
                  <div className="font-medium">{s.description}</div>
                  <div className="text-muted-foreground font-mono text-xs">
                    {s.queue}/{s.job} · {s.every ? `every ${Math.round(s.every() / 1000)} s` : s.cron}
                  </div>
                </TableCell>
                <TableCell>Next: {formatDateTime(s.nextRunAt)}</TableCell>
                <TableCell className="text-right">
                  <RunNowButton scheduleId={s.id} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="grid gap-2">
        <h2 className="font-medium">Failed jobs</h2>
        {queues.every((q) => q.failed.length === 0) && <p className="text-muted-foreground text-sm">None.</p>}
        {queues.flatMap((q) =>
          q.failed.map((j) => (
            <div key={`${q.name}:${j.id}`} className="grid gap-1 rounded-lg border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs">
                  {q.name}/{j.name} #{j.id}
                </span>
                <span className="text-muted-foreground text-xs">
                  {j.attempts} attempt(s) · {formatDateTime(j.failedAt)}
                </span>
                <div className="ml-auto">
                  <FailedJobButtons queue={q.name} jobId={j.id} />
                </div>
              </div>
              <pre className="bg-muted overflow-auto rounded p-2 text-xs whitespace-pre-wrap">{j.failedReason}</pre>
            </div>
          )),
        )}
      </div>
    </section>
  );
}
