import { randomUUID } from "node:crypto";
import { uploadTicketFile } from "@/features/tickets/service/files";
import { assertSameOrigin, toProblemResponse } from "@/server/api";
import { BadRequestError, UnauthorizedError } from "@/server/errors";
import { clientIp } from "@/server/net";
import { runWithRequestContext } from "@/server/request-context";
import { teamsActorFromRequest } from "@/server/teams-session";

export const dynamic = "force-dynamic";

/**
 * The tab's uploads (PLAN.md §13.2 "The tab"): files for a ticket, as /api/files takes them, as
 * the tab's person. Under /teams so it's inside the Cloudflare Access bypass and gets the tab's
 * cookie; not through the proxy, which would cut request bodies at 10 MB.
 */
export async function POST(request: Request) {
  return runWithRequestContext(
    {
      requestId: request.headers.get("x-request-id") ?? randomUUID(),
      ipAddress: clientIp(request.headers),
      userAgent: request.headers.get("user-agent") ?? undefined,
    },
    async () => {
      try {
        await assertSameOrigin(request);
        const actor = await teamsActorFromRequest(request);
        if (!actor) throw new UnauthorizedError();
        const form = await request.formData().catch(() => {
          throw new BadRequestError("Send multipart/form-data with a file.");
        });
        const file = form.get("file");
        if (!(file instanceof File)) throw new BadRequestError("No file in the upload.");
        if (form.get("for") !== "ticket") throw new BadRequestError("The tab takes files for tickets only.");
        const ticketId = String(form.get("ticketId") ?? "");
        if (ticketId && !/^[0-9a-f-]{36}$/i.test(ticketId)) throw new BadRequestError("Bad ticketId.");
        return Response.json(await uploadTicketFile(actor, { file, ticketId: ticketId || undefined }), {
          status: 201,
        });
      } catch (err) {
        return toProblemResponse(err, "/teams/api/files");
      }
    },
  );
}
