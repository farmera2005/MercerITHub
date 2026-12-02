import { askStream } from "@/features/ai/ask";
import { endpoints } from "@/features/ai/endpoints";
import { handle } from "@/server/api";
import { can } from "@/server/authz";
import { ForbiddenError } from "@/server/errors";

/** Ask the docs (PLAN.md §12.2): checks run in handle(), then the answer streams. */
export const POST = handle(endpoints.ask, async ({ actor, body, request }) => {
  if (!actor || actor.kind !== "user" || !can(actor, "ai.ask"))
    throw new ForbiddenError("Ask the docs is for IT staff.");
  return new Response(askStream(actor, body, request.signal), {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
});
