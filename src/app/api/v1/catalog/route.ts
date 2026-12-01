import { endpoints } from "@/features/tickets/endpoints";
import { catalogForApi } from "@/features/tickets/service/api";
import { handle } from "@/server/api";

export const dynamic = "force-dynamic";

export const GET = handle(endpoints.listCatalog, async () => ({ items: await catalogForApi() }));
