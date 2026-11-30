import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { staleReport } from "@/features/docs/service/metadata";
import { formatDate, formatDay } from "@/lib/format";
import { can } from "@/server/authz";
import { getSetting } from "@/server/settings";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Stale docs" };

const STATUS = {
  overdue: { label: "Overdue", variant: "destructive" as const },
  "due-soon": { label: "Due soon", variant: "outline" as const },
  "no-date": { label: "No review date", variant: "secondary" as const },
};

/** Pages past their review date or due soon, grouped by owner (CSV export alongside). */
export default async function StaleDocsPage({ searchParams }: PageProps<"/reports/stale-docs">) {
  const actor = await requireActor();
  if (!can(actor, "docs.staleReport")) notFound();
  const includeUndated = (await searchParams).undated === "1";
  const [rows, days] = await Promise.all([staleReport(actor, { includeUndated }), getSetting("docs.staleDueSoonDays")]);
  const groups = new Map<string, { owner: string; rows: typeof rows }>();
  for (const r of rows) {
    const key = r.owner?.id ?? "";
    const g = groups.get(key) ?? { owner: r.owner?.name ?? "No owner", rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  const ordered = [...groups.values()].sort((a, b) =>
    a.owner === "No owner" ? 1 : b.owner === "No owner" ? -1 : a.owner.localeCompare(b.owner),
  );
  return (
    <main className="mx-auto grid w-full max-w-5xl gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Stale docs</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Published pages past their review date or due in the next {days} days.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="ghost" size="sm">
            <Link href={includeUndated ? "/reports/stale-docs" : "/reports/stale-docs?undated=1"}>
              {includeUndated ? "Hide pages with no date" : "Include pages with no date"}
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href={`/reports/stale-docs/csv${includeUndated ? "?undated=1" : ""}`} download>
              <Download /> CSV
            </a>
          </Button>
        </div>
      </div>
      {rows.length === 0 && <p className="text-muted-foreground">Nothing is due. Nice.</p>}
      {ordered.map((g) => (
        <section key={g.owner} className="grid gap-2" aria-label={g.owner} data-testid="stale-group">
          <h2 className="font-medium">
            {g.owner} <span className="text-muted-foreground text-sm font-normal">({g.rows.length})</span>
          </h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Page</TableHead>
                <TableHead>Book</TableHead>
                <TableHead>Review due</TableHead>
                <TableHead>Last reviewed</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {g.rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Link href={r.url} className="font-medium hover:underline">
                      {r.title}
                    </Link>
                  </TableCell>
                  <TableCell>{r.book.name}</TableCell>
                  <TableCell>{formatDay(r.reviewDueAt)}</TableCell>
                  <TableCell>{formatDate(r.lastReviewedAt)}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ))}
    </main>
  );
}
