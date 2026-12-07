import { endpoints } from "@/features/tickets/endpoints";
import { ticketForApi } from "@/features/tickets/service/api";
import { deleteTicket } from "@/features/tickets/service/recycle";
import { changeStatus, findTicketId, updateTicket } from "@/features/tickets/service/tickets";
import { handle } from "@/server/api";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";

export const dynamic = "force-dynamic";

export const GET = handle(endpoints.getTicket, ({ actor, params }) => ticketForApi(actor, params.key));

export const PATCH = handle(endpoints.updateTicket, async ({ actor, params, body }) => {
  const id = await findTicketId(db, params.key);
  if (!id) throw new NotFoundError("Ticket not found.");
  const { status, resolutionCode, resolutionNotes, pendingReason, ...fields } = body;
  if (Object.values(fields).some((v) => v !== undefined)) await updateTicket(actor, { id, ...fields });
  if (status) await changeStatus(actor, { id, status, resolutionCode, resolutionNotes, pendingReason });
  return ticketForApi(actor, id);
});

/** Admins only (decision 12d), so not API tokens (they work as agents); deleteTicket checks with can(). */
export const DELETE = handle(endpoints.deleteTicket, async ({ actor, params }) => {
  const id = await findTicketId(db, params.key);
  if (!id) throw new NotFoundError("Ticket not found.");
  await deleteTicket(actor, id);
  return undefined;
});
