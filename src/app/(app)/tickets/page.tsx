import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { QueueFilters, QueueTable } from "@/features/tickets/components/queue-table";
import { TicketFilter } from "@/features/tickets/schemas";
import { listAgents, listAssignmentGroups } from "@/features/tickets/service/config";
import { reviewQueueCount } from "@/features/tickets/email/review";
import { listSavedFilters, listTickets, queueCounts } from "@/features/tickets/service/queries";
import { cn } from "@/lib/utils";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Tickets" };

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** The agent workspace: queues on the left, the selected queue on the right (PLAN.md §10.2). */
export default async function TicketsPage({ searchParams }: PageProps<"/tickets">) {
  const actor = await requireActor();
  if (!can(actor, "tickets.work")) redirect("/portal");
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const parsed = TicketFilter.safeParse({
    queue: one("queue"),
    groupId: one("groupId"),
    status: one("status"),
    type: one("type"),
    priority: one("priority"),
    q: one("q"),
    sort: one("sort"),
    page: one("page"),
  });
  const filter = parsed.success ? parsed.data : TicketFilter.parse({});
  const canDelete = can(actor, "tickets.delete");
  // After "Delete ticket" on a ticket page (Admins): where it went.
  const deleted = canDelete && /^[A-Z]{2,5}-\d{6}$/.test(one("deleted") ?? "") ? one("deleted") : undefined;
  const [list, counts, saved, agents, groups, review] = await Promise.all([
    listTickets(actor, filter),
    queueCounts(actor),
    listSavedFilters(actor),
    listAgents(),
    listAssignmentGroups(),
    can(actor, "tickets.reviewEmail") ? reviewQueueCount() : Promise.resolve(null),
  ]);

  const queueLink = (params: Record<string, string>) => `/tickets?${new URLSearchParams(params).toString()}`;
  const active = (q: string, groupId?: string) => filter.queue === q && (!groupId || filter.groupId === groupId);
  const item = (href: string, label: string, count: number | null, on: boolean, testId?: string) => (
    <li key={href}>
      <Link
        href={href}
        className={cn(
          "hover:bg-accent flex items-center justify-between rounded-md px-3 py-1.5",
          on && "bg-accent font-medium",
        )}
        data-testid={testId}
      >
        <span className="truncate">{label}</span>
        {count !== null && <span className="text-muted-foreground text-xs">{count}</span>}
      </Link>
    </li>
  );

  return (
    <div className="mx-auto flex max-w-screen-2xl gap-6 p-6">
      <nav className="w-52 shrink-0" aria-label="Queues">
        <Button asChild className="mb-4 w-full" data-testid="new-ticket">
          <Link href="/tickets/new">
            <Plus aria-hidden /> New ticket
          </Link>
        </Button>
        <h2 className="text-muted-foreground mb-1 px-3 text-xs font-semibold tracking-wide uppercase">Queues</h2>
        <ul className="grid gap-0.5 text-sm">
          {item(queueLink({ queue: "mine" }), "My tickets", counts.mine, active("mine"), "queue-mine")}
          {item(
            queueLink({ queue: "unassigned" }),
            "Unassigned",
            counts.unassigned,
            active("unassigned"),
            "queue-unassigned",
          )}
          {item(
            queueLink({ queue: "breaching" }),
            "Breaching soon",
            counts.breaching,
            active("breaching"),
            "queue-breaching",
          )}
          {item(queueLink({ queue: "all" }), "All open", null, active("all"))}
          {review !== null && item("/tickets/email-review", "Email review", review, false, "queue-email-review")}
        </ul>
        <h2 className="text-muted-foreground mt-4 mb-1 px-3 text-xs font-semibold tracking-wide uppercase">Groups</h2>
        <ul className="grid gap-0.5 text-sm">
          {counts.groups.map((g) =>
            item(queueLink({ queue: "group", groupId: g.id }), g.name, g.open, active("group", g.id)),
          )}
        </ul>
        {saved.length > 0 && (
          <>
            <h2 className="text-muted-foreground mt-4 mb-1 px-3 text-xs font-semibold tracking-wide uppercase">
              Saved
            </h2>
            <ul className="grid gap-0.5 text-sm">
              {saved.map((s) =>
                item(
                  queueLink(
                    Object.fromEntries(Object.entries(s.filter as Record<string, string>).filter(([, v]) => v)),
                  ),
                  `${s.name}${s.ownerId ? "" : " (shared)"}`,
                  null,
                  false,
                ),
              )}
            </ul>
          </>
        )}
      </nav>
      <main className="grid min-w-0 flex-1 content-start gap-4">
        <h1 className="text-xl font-semibold">
          {filter.queue === "mine"
            ? "My tickets"
            : filter.queue === "unassigned"
              ? "Unassigned"
              : filter.queue === "breaching"
                ? "Breaching soon"
                : filter.queue === "group"
                  ? (counts.groups.find((g) => g.id === filter.groupId)?.name ?? "Group")
                  : "All tickets"}
          <span className="text-muted-foreground ml-2 text-sm font-normal">{list.total}</span>
        </h1>
        {deleted && (
          <p className="bg-muted rounded-md px-3 py-2 text-sm" role="status" data-testid="ticket-deleted">
            {deleted} is in the{" "}
            <Link className="underline" href="/admin/recycle-bin">
              recycle bin
            </Link>
            . It can be restored for 30 days.
          </p>
        )}
        <QueueFilters canShare={can(actor, "tickets.manageSharedFilters")} />
        <QueueTable
          canDelete={canDelete}
          agents={agents}
          groups={groups.filter((g) => g.isActive).map((g) => ({ id: g.id, name: g.name }))}
          rows={list.rows.map((r) => ({
            id: r.id,
            key: r.key,
            title: r.title,
            status: r.status,
            pendingReason: r.pendingReason,
            priority: r.priority,
            isMajorIncident: r.isMajorIncident,
            updatedAt: r.updatedAt.toISOString(),
            requester: r.requester.name,
            assignee: r.assignee?.name ?? null,
            group: r.assignmentGroup?.name ?? null,
            site: r.site?.name ?? null,
            slas: r.slas.map((s) => ({
              kind: s.kind,
              dueAt: iso(s.dueAt),
              metAt: iso(s.metAt),
              pausedAt: iso(s.pausedAt),
              breachedAt: iso(s.breachedAt),
            })),
          }))}
        />
        {list.total > list.pageSize && (
          <div className="flex items-center gap-2 text-sm">
            {list.page > 1 && (
              <Link
                className="underline"
                href={queueLink({ ...(sp as Record<string, string>), page: String(list.page - 1) })}
              >
                Previous
              </Link>
            )}
            <span className="text-muted-foreground">
              Page {list.page} of {Math.ceil(list.total / list.pageSize)}
            </span>
            {list.page * list.pageSize < list.total && (
              <Link
                className="underline"
                href={queueLink({ ...(sp as Record<string, string>), page: String(list.page + 1) })}
              >
                Next
              </Link>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
