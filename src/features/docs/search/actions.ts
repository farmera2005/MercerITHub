"use server";

import { z } from "zod";
import { listTickets } from "@/features/tickets/service/queries";
import { serverAction } from "@/server/actions";
import { can } from "@/server/authz";
import { SearchInput } from "./parse";
import { searchDocs } from "./service";

/** Quick search (Ctrl+K): the first few results as you type; for agents, matching tickets too. */
export const quickSearchAction = serverAction(z.object({ q: z.string().max(500) }), async (actor, input) => {
  const [r, tickets] = await Promise.all([
    searchDocs(actor, SearchInput.parse({ q: input.q }), { pageSize: 8 }),
    can(actor, "tickets.work") && input.q.trim()
      ? listTickets(actor, { queue: "all", status: "any", q: input.q, sort: "updated" }, new Date(), 5)
      : null,
  ]);
  return {
    results: r.results,
    total: r.total,
    tickets: (tickets?.rows ?? []).map((t) => ({ id: t.id, key: t.key, title: t.title, status: t.status })),
  };
});
