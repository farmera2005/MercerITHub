import "server-only";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import type { Actor } from "./actor";
import { appUrls, requestOrigin } from "./site";
import { AppError, ForbiddenError, UnauthorizedError, ValidationError } from "./errors";
import { logger } from "./logger";
import { runWithRequestContext, type RequestContext } from "./request-context";
import { clientIp } from "./net";
import { resolveActor } from "./session";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Who may call an endpoint. Users are always further checked with can() inside the handler. */
export type EndpointAuth = "public" | "user" | { scope: string };

/**
 * An API contract: shared by the route handler (validation) and the OpenAPI document.
 * Define endpoints in `features/<feature>/endpoints.ts` and list them in `server/openapi.ts`.
 */
type Schema = z.ZodType | undefined;

export interface Endpoint<
  P extends Schema = Schema,
  Q extends Schema = Schema,
  B extends Schema = Schema,
  R extends z.ZodType = z.ZodType,
> {
  method: Method;
  /** OpenAPI-style path, e.g. "/api/v1/shelves/{shelfId}". */
  path: string;
  summary: string;
  tags: string[];
  auth: EndpointAuth;
  params?: P;
  query?: Q;
  body?: B;
  response: R;
  /** Success status (default 200). */
  status?: number;
}

export function defineEndpoint<
  P extends Schema = undefined,
  Q extends Schema = undefined,
  B extends Schema = undefined,
  R extends z.ZodType = z.ZodType,
>(e: Endpoint<P, Q, B, R>): Endpoint<P, Q, B, R> {
  return e;
}

/** The parsed type of an optional schema slot, or `Empty` when the endpoint has none. */
type Parsed<T, Empty> = [Exclude<T, undefined>] extends [never]
  ? Empty
  : Exclude<T, undefined> extends z.ZodType
    ? z.output<Exclude<T, undefined>>
    : Empty;

export interface HandlerContext<E extends Endpoint> {
  actor: E["auth"] extends "public" ? Actor | null : Actor;
  params: Parsed<E["params"], Record<string, never>>;
  query: Parsed<E["query"], Record<string, never>>;
  body: Parsed<E["body"], undefined>;
  request: NextRequest;
}

type RouteCtx = { params: Promise<Record<string, string | string[]>> };

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Wraps a route handler: request id, CSRF origin check, actor resolution, zod validation
 * of params/query/body, and problem+json errors (RFC 9457).
 */
export function handle<E extends Endpoint>(
  endpoint: E,
  fn: (ctx: HandlerContext<E>) => Promise<z.input<E["response"]> | Response>,
) {
  return async (request: NextRequest, routeCtx?: RouteCtx): Promise<Response> => {
    const reqCtx: RequestContext = {
      requestId: request.headers.get("x-request-id") ?? randomUUID(),
      ipAddress: clientIp(request.headers),
      userAgent: request.headers.get("user-agent") ?? undefined,
    };
    return runWithRequestContext(reqCtx, async () => {
      const started = performance.now();
      let status = 500;
      try {
        const bearer = request.headers.get("authorization")?.startsWith("Bearer ");
        if (UNSAFE.has(request.method) && !bearer) await assertSameOrigin(request);

        const actor = await resolveActor(request);
        if (endpoint.auth !== "public" && !actor) throw new UnauthorizedError();
        if (typeof endpoint.auth === "object" && actor?.kind === "api_token") {
          if (!actor.scopes?.includes(endpoint.auth.scope))
            throw new ForbiddenError(`Token lacks scope ${endpoint.auth.scope}.`);
        }

        const rawParams = routeCtx ? await routeCtx.params : {};
        const params = parse(endpoint.params, rawParams);
        const query = parse(endpoint.query, Object.fromEntries(request.nextUrl.searchParams));
        const body = endpoint.body ? parse(endpoint.body, await readJson(request)) : undefined;

        const result = await fn({ actor, params, query, body, request } as HandlerContext<E>);
        if (result instanceof Response) {
          status = result.status;
          return withRequestId(result, reqCtx.requestId);
        }
        const output = process.env.NODE_ENV === "production" ? result : endpoint.response.parse(result);
        status = endpoint.status ?? 200;
        if (status === 204) return withRequestId(new Response(null, { status }), reqCtx.requestId);
        return withRequestId(Response.json(output, { status }), reqCtx.requestId);
      } catch (err) {
        const res = toProblemResponse(err, request.nextUrl.pathname);
        status = res.status;
        return withRequestId(res, reqCtx.requestId);
      } finally {
        logger.info(
          {
            method: request.method,
            path: request.nextUrl.pathname,
            status,
            ms: Math.round(performance.now() - started),
          },
          "api request",
        );
      }
    });
  };
}

function parse<T extends z.ZodType | undefined>(schema: T, input: unknown) {
  if (!schema) return {};
  const result = schema.safeParse(input);
  if (!result.success) throw new ValidationError(result.error.issues);
  return result.data;
}

async function readJson(request: NextRequest): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) throw new AppError(415, "Unsupported media type", "Send application/json.");
  try {
    return await request.json();
  } catch {
    throw new AppError(400, "Bad request", "The request body is not valid JSON.");
  }
}

/**
 * Cookie-authenticated writes must come from our own origin (CSRF defence): the site's address or
 * its internet address (decision 44), or before one is set (a fresh install), the host the
 * request itself came in on.
 */
export async function assertSameOrigin(request: Request): Promise<void> {
  const origin = request.headers.get("origin");
  const urls = await appUrls();
  const expected = urls ? urls.map((u) => new URL(u).origin) : [requestOrigin(request.headers)];
  if (!origin || !expected.includes(origin)) throw new ForbiddenError("Cross-origin request rejected.");
}

export function toProblemResponse(err: unknown, instance?: string): Response {
  if (err instanceof AppError) {
    return Response.json(err.toProblem(instance), {
      status: err.status,
      headers: { "content-type": "application/problem+json" },
    });
  }
  if (err instanceof z.ZodError) {
    return toProblemResponse(new ValidationError(err.issues), instance);
  }
  logger.error({ err }, "unhandled API error");
  return Response.json(
    { type: "about:blank", title: "Internal server error", status: 500, instance },
    { status: 500, headers: { "content-type": "application/problem+json" } },
  );
}

function withRequestId(res: Response, requestId: string): Response {
  try {
    res.headers.set("x-request-id", requestId);
    return res;
  } catch {
    // immutable headers (e.g. a Response.redirect); copy instead
    const copy = new Response(res.body, res);
    copy.headers.set("x-request-id", requestId);
    return copy;
  }
}
