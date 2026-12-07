import Link from "next/link";
import { StatusBadge } from "@/features/tickets/components/badges";
import type { TicketStatus } from "@/generated/prisma/enums";
import { formatDateTime } from "@/lib/format";

/** The person's tickets in the tab, each opening the tab's ticket page. */
export function TabTicketList({
  tickets,
  empty,
}: {
  tickets: Array<{ id: string; key: string; title: string; status: TicketStatus; updatedAt: Date }>;
  empty: string;
}) {
  if (!tickets.length) return <p className="text-muted-foreground text-sm">{empty}</p>;
  return (
    <ul className="grid gap-2">
      {tickets.map((t) => (
        <li key={t.id}>
          <Link
            href={`/teams/tickets/${t.key}`}
            className="hover:bg-accent/50 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3"
            data-testid="tab-ticket"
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
  );
}
