import { Readable } from "node:stream";
import { toProblemResponse } from "@/server/api";
import { NotFoundError, UnauthorizedError } from "@/server/errors";
import { resolveActor } from "@/server/session";
import { checkDownload, INLINE_IMAGE_TYPES, openForDownload } from "@/features/docs/service/attachments";

export const dynamic = "force-dynamic";

type Ctx = RouteContext<"/api/files/[id]">;

async function authorize(request: Request, ctx: Ctx) {
  const actor = await resolveActor(request);
  if (!actor) throw new UnauthorizedError();
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundError();
  return { actor, id };
}

function headersFor(a: Awaited<ReturnType<typeof checkDownload>>) {
  const inline = a.kind === "IMAGE" && INLINE_IMAGE_TYPES.has(a.contentType);
  return {
    "content-type": inline || a.kind === "EXPORT" ? a.contentType : "application/octet-stream",
    "content-length": String(a.sizeBytes),
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    "cache-control": "private, max-age=300",
  };
}

/** Permission-checked download. Images from the allowlist display inline; everything else downloads. */
export async function GET(request: Request, ctx: Ctx) {
  try {
    const { actor, id } = await authorize(request, ctx);
    const { attachment, stream } = await openForDownload(actor, id);
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers: headersFor(attachment) });
  } catch (err) {
    return toProblemResponse(err);
  }
}

/** Same checks without the body: the editor polls this until a fresh upload is scanned (409 → 200). */
export async function HEAD(request: Request, ctx: Ctx) {
  try {
    const { actor, id } = await authorize(request, ctx);
    return new Response(null, { headers: headersFor(await checkDownload(actor, id)) });
  } catch (err) {
    const res = toProblemResponse(err);
    return new Response(null, { status: res.status, headers: { "cache-control": "no-store" } });
  }
}
