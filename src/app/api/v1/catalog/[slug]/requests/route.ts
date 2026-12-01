import { endpoints } from "@/features/tickets/endpoints";
import { submitRequest } from "@/features/tickets/service/catalog";
import { handle } from "@/server/api";
import { db } from "@/server/db";

export const dynamic = "force-dynamic";

export const POST = handle(endpoints.submitRequest, async ({ actor, params, body }) => {
  const r = await submitRequest(actor, { item: params.slug, formData: body.formData, onBehalfOfId: body.onBehalfOfId });
  const t = await db.ticket.findUniqueOrThrow({ where: { id: r.id }, select: { status: true } });
  return { id: r.id, key: r.key, status: t.status, url: `/tickets/${r.key}`, awaitingApproval: r.awaitingApproval };
});
