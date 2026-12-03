import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { QueueFilters, QueueTable } from "@/features/tickets/components/queue-table";
import { TicketFilter } from "@/features/tickets/schemas";
import { listAgents, listAssignmentGroups } from "@/features/tickets/service/config";
import { listTickets } from "@/features/tickets/service/queries";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Tickets" };

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * The agent workspace (PLAN.md §10.2): the queue chosen in the main menu (Tickets: My tickets,
 * Unassigned, the groups, saved filters…), with its filters.
 */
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
  const [list, agents, groups] = await Promise.all([listTickets(actor, filter), listAgents(), listAssignmentGroups()]);

  const queueLink = (params: Record<string, string>) => `/tickets?${new URLSearchParams(params).toString()}`;
  return (
    <main className="mx-auto grid max-w-screen-2xl content-start gap-4 p-6">
      <h1 className="text-xl font-semibold">
        {filter.queue === "mine"
          ? "My tickets"
          : filter.queue === "unassigned"
            ? "Unassigned"
            : filter.queue === "breaching"
              ? "Breaching soon"
              : filter.queue === "group"
                ? (groups.find((g) => g.id === filter.groupId)?.name ?? "Group")
                : "All tickets"}
        <span className="text-muted-foreground ml-2 text-sm font-normal">{list.total}</span>
      </h1>
      <QueueFilters canShare={can(actor, "tickets.manageSharedFilters")} />
      <QueueTable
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
  );
}
