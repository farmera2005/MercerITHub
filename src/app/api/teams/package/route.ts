import { buildTeamsPackage } from "@/features/integrations/teams/service";
import { toProblemResponse } from "@/server/api";
import { UnauthorizedError } from "@/server/errors";
import { resolveActor } from "@/server/session";

export const dynamic = "force-dynamic";

/** Admin → Teams' "Download the app package": manifest.json and the icons, zipped. */
export async function GET(request: Request) {
  try {
    const actor = await resolveActor(request);
    if (!actor) throw new UnauthorizedError();
    const pkg = await buildTeamsPackage(actor);
    return new Response(Buffer.from(pkg.body), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${pkg.filename}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    return toProblemResponse(err);
  }
}
