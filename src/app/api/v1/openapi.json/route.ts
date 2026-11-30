import { buildOpenApiDocument } from "@/server/openapi";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(buildOpenApiDocument());
}
