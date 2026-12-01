import type { Metadata } from "next";
import Link from "next/link";
import { StatusBadge } from "@/features/tickets/components/badges";
import { CatalogIcon } from "@/features/tickets/components/catalog-icon";
import { DescribeProblem } from "@/features/tickets/components/describe-problem";
import { listCatalog } from "@/features/tickets/service/catalog";
import { myTickets } from "@/features/tickets/service/queries";
import { listSites } from "@/features/admin/sites";
import { formatDateTime } from "@/lib/format";
import { db } from "@/server/db";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Get help" };

/** The employee portal (PLAN.md §10.2): describe the problem, then My tickets. */
export default async function PortalPage() {
  const actor = await requireActor();
  const [sites, open, closed, me, catalog] = await Promise.all([
    listSites(),
    myTickets(actor, { open: true }),
    myTickets(actor, { open: false }),
    db.user.findUnique({ where: { id: actor.userId }, select: { siteId: true } }),
    listCatalog({ activeOnly: true }),
  ]);
  return (
    <main className="mx-auto grid max-w-3xl gap-8 p-6">
      <section className="grid gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Get help from IT</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Describe what&apos;s wrong. Matching help articles show first.
          </p>
        </div>
        <DescribeProblem
          o={{
            sites: sites.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name })),
            mySiteId: me?.siteId ?? null,
          }}
        />
      </section>

      {catalog.length > 0 && (
        <section className="grid gap-3" aria-label="Request something" data-testid="catalog">
          <div>
            <h2 className="font-medium">Request something</h2>
            <p className="text-muted-foreground text-sm">Accounts, equipment, software and access.</p>
          </div>
          <ul className="grid gap-2 sm:grid-cols-2">
            {catalog.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/portal/request/${c.slug}`}
                  className="hover:bg-accent/50 flex h-full items-start gap-3 rounded-lg border p-3"
                >
                  <CatalogIcon name={c.icon} className="text-primary mt-0.5 size-5 shrink-0" />
                  <span className="grid gap-0.5">
                    <span className="font-medium">{c.name}</span>
                    {c.description && <span className="text-muted-foreground text-xs">{c.description}</span>}
                    {c._count.approvalSteps > 0 && (
                      <span className="text-muted-foreground text-xs italic">Needs approval</span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="grid gap-2" aria-label="My tickets" data-testid="my-tickets">
        <h2 className="font-medium">My tickets</h2>
        {open.length === 0 && closed.length === 0 && <p className="text-muted-foreground text-sm">None yet.</p>}
        <ul className="grid gap-2">
          {[...open, ...closed.slice(0, 10)].map((t) => (
            <li key={t.id}>
              <Link
                href={`/tickets/${t.key}`}
                className="hover:bg-accent/50 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3"
              >
                <span className="text-muted-foreground font-mono text-xs">{t.key}</span>
                <span className="font-medium">{t.title}</span>
                <span className="ml-auto flex items-center gap-2">
                  <StatusBadge status={t.status} />
                  <span className="text-muted-foreground text-xs">updated {formatDateTime(t.updatedAt)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
