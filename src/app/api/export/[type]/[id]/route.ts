import { randomUUID } from "node:crypto";
import { z } from "zod";
import { renderExport } from "@/features/docs/export/render";
import { toProblemResponse } from "@/server/api";
import { BadRequestError, UnauthorizedError } from "@/server/errors";
import { clientIp } from "@/server/net";
import { runWithRequestContext } from "@/server/request-context";
import { resolveActor } from "@/server/session";

export const dynamic = "force-dynamic";

const Params = z.object({ type: z.enum(["page", "chapter"]), id: z.uuid() });
const FORMATS = { md: "MARKDOWN", html: "HTML", pdf: "PDF" } as const;

/**
 * Page and chapter exports, built in the request: /api/export/page/<id>?format=md|html|pdf.
 * Books are larger and go through the worker (Exports page).
 */
export async function GET(request: Request, ctx: RouteContext<"/api/export/[type]/[id]">) {
  return runWithRequestContext(
    {
      requestId: request.headers.get("x-request-id") ?? randomUUID(),
      ipAddress: clientIp(request.headers),
      userAgent: request.headers.get("user-agent") ?? undefined,
    },
    async () => {
      try {
        const actor = await resolveActor(request);
        if (!actor) throw new UnauthorizedError();
        const params = Params.safeParse(await ctx.params);
        if (!params.success) throw new BadRequestError("Export a page or a chapter; books export from the book page.");
        const format = FORMATS[new URL(request.url).searchParams.get("format") as keyof typeof FORMATS];
        if (!format) throw new BadRequestError("format must be md, html or pdf.");
        const ref = {
          type: params.data.type === "page" ? ("PAGE" as const) : ("CHAPTER" as const),
          id: params.data.id,
        };
        const file = await renderExport(actor, ref, format);
        return new Response(Buffer.from(file.body), {
          headers: {
            "content-type": file.contentType,
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
            "cache-control": "no-store",
          },
        });
      } catch (err) {
        return toProblemResponse(err);
      }
    },
  );
}
