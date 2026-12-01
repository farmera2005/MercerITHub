import type { Metadata } from "next";
import Link from "next/link";
import { StatusBadge } from "@/features/tickets/components/badges";
import { myPendingApprovals, myRecentDecisions } from "@/features/tickets/service/catalog";
import { formatDateTime } from "@/lib/format";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Approvals" };

/** Requests waiting for the signed-in person's decision (design D, proposal C). */
export default async function ApprovalsPage() {
  const actor = await requireActor();
  const [pending, recent] = await Promise.all([myPendingApprovals(actor), myRecentDecisions(actor)]);
  return (
    <main className="mx-auto grid max-w-3xl gap-8 p-6">
      <section className="grid gap-3" aria-label="Waiting for you" data-testid="pending-approvals">
        <div>
          <h1 className="text-2xl font-semibold">Approvals</h1>
          <p className="text-muted-foreground mt-1 text-sm">Requests waiting for your decision.</p>
        </div>
        {pending.length === 0 && <p className="text-muted-foreground text-sm">Nothing is waiting for you.</p>}
        <ul className="grid gap-2">
          {pending.map((a) => (
            <li key={a.id}>
              <Link
                href={`/approvals/${a.id}`}
                className="hover:bg-accent/50 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3"
              >
                <span className="text-muted-foreground font-mono text-xs">{a.key}</span>
                <span className="font-medium">{a.ticket.title}</span>
                <span className="text-muted-foreground ml-auto text-xs">
                  from {a.ticket.requester.name} · {formatDateTime(a.createdAt)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {recent.length > 0 && (
        <section className="grid gap-2" aria-label="Your recent decisions">
          <h2 className="font-medium">Your recent decisions</h2>
          <ul className="grid gap-1 text-sm">
            {recent.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Link href={`/tickets/${a.key}`} className="font-mono text-xs hover:underline">
                  {a.key}
                </Link>
                <span>{a.ticket.title}</span>
                <span className={a.status === "APPROVED" ? "text-primary" : "text-danger"}>
                  {a.status === "APPROVED" ? "Approved" : "Rejected"}
                </span>
                <span className="text-muted-foreground ml-auto flex items-center gap-2 text-xs">
                  <StatusBadge status={a.ticket.status} />
                  {formatDateTime(a.decidedAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
