import { endpoints } from "@/features/tickets/endpoints";
import { ticketSummary } from "@/features/tickets/service/api";
import { listTickets } from "@/features/tickets/service/queries";
import { createTicket } from "@/features/tickets/service/tickets";
import { handle } from "@/server/api";

export const dynamic = "force-dynamic";

export const GET = handle(endpoints.listTickets, async ({ actor, query }) => {
  const r = await listTickets(actor, query);
  return { tickets: r.rows.map(ticketSummary), total: r.total, page: r.page, pageSize: r.pageSize };
});

export const POST = handle(endpoints.createTicket, async ({ actor, body }) => {
  const t = await createTicket(actor, body, { channel: "API" });
  return { id: t.id, key: t.key, status: t.status, url: `/tickets/${t.key}` };
});
