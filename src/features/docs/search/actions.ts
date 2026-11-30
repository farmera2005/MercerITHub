"use server";

import { z } from "zod";
import { serverAction } from "@/server/actions";
import { SearchInput } from "./parse";
import { searchDocs } from "./service";

/** Quick search (Ctrl+K): the first few results as you type. */
export const quickSearchAction = serverAction(z.object({ q: z.string().max(500) }), async (actor, input) => {
  const r = await searchDocs(actor, SearchInput.parse({ q: input.q }), { pageSize: 8 });
  return { results: r.results, total: r.total };
});
