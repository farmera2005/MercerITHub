import { buildOpenApiDocument } from "@/server/openapi";
import { baseUrlFor } from "@/server/site";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return Response.json(buildOpenApiDocument(await baseUrlFor(request.headers)));
}
