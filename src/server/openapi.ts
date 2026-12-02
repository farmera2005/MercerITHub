import "server-only";
import { createDocument, type ZodOpenApiOperationObject, type ZodOpenApiPathsObject } from "zod-openapi";
import { z } from "zod";
import type { Endpoint } from "./api";
import { config } from "./config";
import { endpoints as systemEndpoints } from "@/features/admin/endpoints";
import { endpoints as docsEndpoints } from "@/features/docs/endpoints";
import { endpoints as ticketEndpoints } from "@/features/tickets/endpoints";
import { endpoints as aiEndpoints } from "@/features/ai/endpoints";

/** Every v1 endpoint, by feature. Add each feature's endpoint list here. */
const allEndpoints: Endpoint[] = [
  ...Object.values(systemEndpoints),
  ...Object.values(docsEndpoints),
  ...Object.values(ticketEndpoints),
  ...Object.values(aiEndpoints),
];

const Problem = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string().optional(),
    instance: z.string().optional(),
    errors: z.array(z.object({ path: z.string(), message: z.string(), code: z.string() })).optional(),
  })
  .meta({ id: "Problem", description: "RFC 9457 problem details" });

/** `serverUrl`: the site's address (or the one the request used, before it's set). */
export function buildOpenApiDocument(serverUrl = "/") {
  const paths: ZodOpenApiPathsObject = {};
  for (const e of allEndpoints) {
    const op: ZodOpenApiOperationObject = {
      summary: e.summary,
      tags: e.tags,
      security: e.auth === "public" ? [] : [{ session: [] }, { bearer: [] }],
      requestParams: {
        ...(e.params ? { path: e.params as z.ZodObject } : {}),
        ...(e.query ? { query: e.query as z.ZodObject } : {}),
      },
      ...(e.body ? { requestBody: { content: { "application/json": { schema: e.body } } } } : {}),
      responses: {
        [String(e.status ?? 200)]: {
          description: "Success",
          ...(e.status === 204 ? {} : { content: { "application/json": { schema: e.response } } }),
        },
        default: { description: "Error", content: { "application/problem+json": { schema: Problem } } },
      },
    };
    paths[e.path] = { ...paths[e.path], [e.method.toLowerCase()]: op };
  }
  return createDocument({
    openapi: "3.1.0",
    info: { title: `${config().APP_NAME} API`, version: "1" },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        session: { type: "apiKey", in: "cookie", name: "ithub.session_token" },
        bearer: { type: "http", scheme: "bearer", description: "Scoped API token (Admin → API tokens)" },
      },
    },
    paths,
  });
}
