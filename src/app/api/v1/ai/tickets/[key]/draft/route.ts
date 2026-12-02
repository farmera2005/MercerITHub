import { endpoints } from "@/features/ai/endpoints";
import { SSE_HEADERS } from "@/features/ai/sources";
import { draftStream } from "@/features/ai/ticket-panel";
import { findTicketId } from "@/features/tickets/service/tickets";
import { handle } from "@/server/api";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { ForbiddenError, NotFoundError } from "@/server/errors";

export const dynamic = "force-dynamic";

/** Draft a fix / Draft a reply (PLAN.md §12.2): checks run in handle(), then the draft streams. */
export const POST = handle(endpoints.draft, async ({ actor, params, body, request }) => {
  if (!actor || actor.kind !== "user" || !can(actor, "ai.ticketPanel"))
    throw new ForbiddenError("Drafts are for agents.");
  const id = await findTicketId(db, params.key);
  if (!id) throw new NotFoundError("Ticket not found.");
  return new Response(draftStream(actor, id, body, request.signal), { headers: SSE_HEADERS });
});
