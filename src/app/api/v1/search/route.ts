import { endpoints } from "@/features/docs/endpoints";
import { searchDocs } from "@/features/docs/search/service";
import { handle } from "@/server/api";

export const dynamic = "force-dynamic";

export const GET = handle(endpoints.search, async ({ actor, query }) => {
  const { results, total, page, pageSize } = await searchDocs(actor, query);
  return { results, total, page, pageSize };
});
