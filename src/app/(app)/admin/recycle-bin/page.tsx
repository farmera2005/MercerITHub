import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listDeleted } from "@/features/docs/service/recycle";
import { listDeletedTickets } from "@/features/tickets/service/recycle";
import { formatDate, formatDateTime } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";
import { RestoreButton } from "./restore-button";

export const metadata: Metadata = { title: "Recycle bin" };

const TYPE = { SHELF: "Shelf", BOOK: "Book", CHAPTER: "Chapter", PAGE: "Page" } as const;

export default async function RecycleBinPage() {
  const actor = await requireActor();
  if (!can(actor, "admin.recycleBin")) notFound();
  const showTickets = can(actor, "tickets.delete");
  const [rows, tickets] = await Promise.all([
    listDeleted(actor),
    showTickets ? listDeletedTickets(actor) : Promise.resolve([]),
  ]);
  return (
    <section className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold">Recycle bin</h1>
        <p className="text-muted-foreground text-sm">
          Deleted docs{showTickets && " and tickets"} are kept for 30 days, then removed permanently. Restoring a book
          brings back everything deleted with it.
        </p>
      </div>
      {showTickets && <h2 className="font-semibold">Docs</h2>}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Item</TableHead>
            <TableHead>Deleted</TableHead>
            <TableHead>Purged on</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={4} className="text-muted-foreground">
                No deleted docs.
              </TableCell>
            </TableRow>
          )}
          {rows.map((r) => (
            <TableRow key={`${r.type}:${r.id}`}>
              <TableCell>
                <span className="text-muted-foreground mr-2 text-xs">{TYPE[r.type as keyof typeof TYPE]}</span>
                <span className="font-medium">{r.name}</span>
                {r.context && <span className="text-muted-foreground"> · {r.context}</span>}
              </TableCell>
              <TableCell>
                {formatDateTime(r.deletedAt)} by {r.deletedBy}
              </TableCell>
              <TableCell>{formatDate(r.purgeAt)}</TableCell>
              <TableCell className="text-right">
                <RestoreButton type={r.type as keyof typeof TYPE} id={r.id} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {showTickets && (
        <>
          <h2 className="font-semibold">Tickets</h2>
          <Table data-testid="deleted-tickets">
            <TableHeader>
              <TableRow>
                <TableHead>Ticket</TableHead>
                <TableHead>Deleted</TableHead>
                <TableHead>Purged on</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {tickets.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-muted-foreground">
                    No deleted tickets.
                  </TableCell>
                </TableRow>
              )}
              {tickets.map((t) => (
                <TableRow key={t.id} data-testid="deleted-ticket">
                  <TableCell>
                    <span className="text-muted-foreground mr-2 font-mono text-xs">{t.key}</span>
                    <span className="font-medium">{t.title}</span>
                    {t.requester && <span className="text-muted-foreground"> · {t.requester}</span>}
                  </TableCell>
                  <TableCell>
                    {formatDateTime(t.deletedAt)} by {t.deletedBy}
                  </TableCell>
                  <TableCell>{formatDate(t.purgeAt)}</TableCell>
                  <TableCell className="text-right">
                    <RestoreButton type="TICKET" id={t.id} label={`Restore ${t.key}`} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </section>
  );
}
