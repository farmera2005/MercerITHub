import { Readable } from "node:stream";
import { checkDownload, downloadHeaders, openForDownload } from "@/features/docs/service/attachments";
import { toProblemResponse } from "@/server/api";
import { NotFoundError, UnauthorizedError } from "@/server/errors";
import { teamsActorFromRequest } from "@/server/teams-session";

export const dynamic = "force-dynamic";

type Ctx = RouteContext<"/teams/api/files/[id]">;

async function authorize(request: Request, ctx: Ctx) {
  const actor = await teamsActorFromRequest(request);
  if (!actor) throw new UnauthorizedError();
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundError();
  return { actor, id };
}

/** The tab's downloads: /api/files/[id]'s checks, as the tab's person (a requester). */
export async function GET(request: Request, ctx: Ctx) {
  try {
    const { actor, id } = await authorize(request, ctx);
    const { attachment, stream } = await openForDownload(actor, id);
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers: downloadHeaders(attachment) });
  } catch (err) {
    return toProblemResponse(err);
  }
}

/** Same checks without the body. */
export async function HEAD(request: Request, ctx: Ctx) {
  try {
    const { actor, id } = await authorize(request, ctx);
    return new Response(null, { headers: downloadHeaders(await checkDownload(actor, id)) });
  } catch (err) {
    const res = toProblemResponse(err);
    return new Response(null, { status: res.status, headers: { "cache-control": "no-store" } });
  }
}
