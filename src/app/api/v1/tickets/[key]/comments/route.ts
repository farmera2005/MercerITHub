import { endpoints } from "@/features/tickets/endpoints";
import { addComment, findTicketId } from "@/features/tickets/service/tickets";
import { ticketKey } from "@/features/tickets/state-machines";
import { handle } from "@/server/api";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";

export const dynamic = "force-dynamic";

export const POST = handle(endpoints.addComment, async ({ actor, params, body }) => {
  const id = await findTicketId(db, params.key);
  if (!id) throw new NotFoundError("Ticket not found.");
  const r = await addComment(
    actor,
    { ticketId: id, bodyHtml: body.bodyHtml, visibility: body.visibility },
    { channel: "API" },
  );
  const t = await db.ticket.findUniqueOrThrow({ where: { id: r.ticketId }, select: { type: true, number: true } });
  return { commentId: r.commentId, ticketKey: ticketKey(t) };
});
