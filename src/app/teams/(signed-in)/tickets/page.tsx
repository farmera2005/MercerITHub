import type { Metadata } from "next";
import { TabTicketList } from "@/features/integrations/teams/components/tab-ticket-list";
import { myTickets } from "@/features/tickets/service/queries";
import { requireTeamsActor } from "@/server/session";

export const metadata: Metadata = { title: "My tickets" };

/** The tab's My tickets: open ones, then the recently finished. */
export default async function TeamsMyTicketsPage() {
  const actor = await requireTeamsActor();
  const [open, closed] = await Promise.all([myTickets(actor, { open: true }), myTickets(actor, { open: false })]);
  return (
    <main className="mx-auto grid max-w-3xl gap-6 p-4 sm:p-6" data-testid="my-tickets">
      <h1 className="text-xl font-semibold">My tickets</h1>
      <section className="grid gap-2" aria-label="Open">
        <h2 className="text-muted-foreground text-sm font-medium">Open</h2>
        <TabTicketList tickets={open} empty="None open." />
      </section>
      <section className="grid gap-2" aria-label="Finished">
        <h2 className="text-muted-foreground text-sm font-medium">Finished</h2>
        <TabTicketList tickets={closed.slice(0, 20)} empty="None yet." />
      </section>
    </main>
  );
}
