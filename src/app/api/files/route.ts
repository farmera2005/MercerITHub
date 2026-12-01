import { randomUUID } from "node:crypto";
import { assertSameOrigin, toProblemResponse } from "@/server/api";
import { BadRequestError, UnauthorizedError } from "@/server/errors";
import { clientIp } from "@/server/net";
import { runWithRequestContext } from "@/server/request-context";
import { resolveActor } from "@/server/session";
import { uploadAttachment } from "@/features/docs/service/attachments";
import { uploadTicketFile } from "@/features/tickets/service/files";

export const dynamic = "force-dynamic";

/**
 * Upload (multipart/form-data): `file` plus `pageId` for a docs page, or `for=ticket` (and
 * `ticketId` once the ticket exists) for a ticket. Returns { id, url, filename, kind }.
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
        // Cookie sessions must come from our own pages (CSRF); API tokens can't be forged by a page.
        if (!request.headers.get("authorization")?.startsWith("Bearer ")) await assertSameOrigin(request);
        const actor = await resolveActor(request);
        if (!actor) throw new UnauthorizedError();
        const form = await request.formData().catch(() => {
          throw new BadRequestError("Send multipart/form-data with a file.");
        });
        const file = form.get("file");
        const pageId = String(form.get("pageId") ?? "");
        if (!(file instanceof File)) throw new BadRequestError("No file in the upload.");
        if (form.get("for") === "ticket") {
          const ticketId = String(form.get("ticketId") ?? "");
          if (ticketId && !/^[0-9a-f-]{36}$/i.test(ticketId)) throw new BadRequestError("Bad ticketId.");
          return Response.json(await uploadTicketFile(actor, { file, ticketId: ticketId || undefined }), {
            status: 201,
          });
        }
        if (!/^[0-9a-f-]{36}$/i.test(pageId)) throw new BadRequestError("Missing pageId.");
        return Response.json(await uploadAttachment(actor, { pageId, file }), { status: 201 });
      } catch (err) {
        return toProblemResponse(err, "/api/files");
      }
    },
  );
}
