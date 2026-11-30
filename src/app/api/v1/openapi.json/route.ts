import { buildOpenApiDocument } from "@/server/openapi";

export async function GET() {
  return Response.json(buildOpenApiDocument());
}
