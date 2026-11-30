import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AUDIT_PAGE_SIZE, AuditQuery, listAuditEvents } from "@/features/admin/audit";
import { formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Audit log" };

export default async function AuditPage({ searchParams }: PageProps<"/admin/audit">) {
  const actor = await requireActor();
  if (!can(actor, "admin.audit")) notFound();
  const raw = Object.fromEntries(
    Object.entries(await searchParams).filter(([, v]) => typeof v === "string" && v !== ""),
  );
  const parsed = AuditQuery.safeParse(raw);
  const query = parsed.success ? parsed.data : AuditQuery.parse({});
  const { total, events } = await listAuditEvents(query);
  const pages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
  const filters = new URLSearchParams(Object.entries(raw).filter(([k]) => k !== "page") as [string, string][]);
  const pageHref = (p: number) => `?${new URLSearchParams([...filters, ["page", String(p)]])}`;

  return (
    <section className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">Audit log</h1>
          <p className="text-muted-foreground text-sm">
            Every change, sign-in and permission change. Kept for one year.
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <a href={`/admin/audit/export?${filters}`} download>
            Export CSV
          </a>
        </Button>
      </div>
      <form className="flex flex-wrap gap-2" role="search">
        <Input name="q" defaultValue={query.q} placeholder="Search action, summary, id or IP" className="max-w-xs" />
        <Input name="action" defaultValue={query.action} placeholder="Action prefix, e.g. auth." className="max-w-44" />
        <Input
          name="from"
          type="date"
          defaultValue={raw.from as string | undefined}
          className="max-w-40"
          aria-label="From"
        />
        <Input name="to" type="date" defaultValue={raw.to as string | undefined} className="max-w-40" aria-label="To" />
        <Button type="submit" variant="secondary">
          Filter
        </Button>
      </form>
      <p className="text-muted-foreground text-sm">{total} event(s)</p>
      <ol className="divide-y rounded-lg border text-sm" data-testid="audit-events">
        {events.map((e) => (
          <li key={e.id} className="p-3">
            <details>
              <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-muted-foreground w-44 shrink-0">{formatDateTime(e.occurredAt)}</span>
                <span className="font-mono text-xs">{e.action}</span>
                <span className="truncate">{e.summary ?? `${e.entityType} ${e.entityId ?? ""}`}</span>
                <span className="text-muted-foreground ml-auto text-xs">
                  {e.actor ? <Link href={`/admin/users/${e.actor.id}`}>{e.actor.name}</Link> : e.actorType}
                  {e.ipAddress ? ` · ${e.ipAddress}` : ""}
                </span>
              </summary>
              <div className="mt-2 grid gap-2 md:grid-cols-2">
                <div>
                  <div className="text-muted-foreground text-xs">Before</div>
                  <pre className="bg-muted max-h-64 overflow-auto rounded p-2 text-xs">
                    {JSON.stringify(e.before, null, 2) ?? "—"}
                  </pre>
                </div>
                <div>
                  <div className="text-muted-foreground text-xs">After</div>
                  <pre className="bg-muted max-h-64 overflow-auto rounded p-2 text-xs">
                    {JSON.stringify(e.after, null, 2) ?? "—"}
                  </pre>
                </div>
                <p className="text-muted-foreground text-xs md:col-span-2">
                  Entity: {e.entityType} {e.entityId ?? ""} · request {e.requestId ?? "—"}
                </p>
              </div>
            </details>
          </li>
        ))}
      </ol>
      {pages > 1 && (
        <nav className="flex items-center gap-3 text-sm" aria-label="Pages">
          {query.page > 1 && <Link href={pageHref(query.page - 1)}>← Newer</Link>}
          <span className="text-muted-foreground">
            Page {query.page} of {pages}
          </span>
          {query.page < pages && <Link href={pageHref(query.page + 1)}>Older →</Link>}
        </nav>
      )}
    </section>
  );
}
