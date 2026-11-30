import "server-only";
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { z } from "zod";
import type { Actor } from "./actor";
import { assertCan, type SystemAction } from "./authz";
import { AppError, UnauthorizedError } from "./errors";
import { logger } from "./logger";
import { clientIp } from "./net";
import { runWithRequestContext } from "./request-context";
import { getActor } from "./session";

export type ActionResult<T = void> =
  { ok: true; data: T } | { ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * Wraps a server action: signed-in actor, optional system permission, zod-validated input,
 * request context for audit (IP, request id), and errors turned into a result instead of throws.
 * Use it for every server action. Content permissions are still checked inside `fn` with can().
 */
export function serverAction<S extends z.ZodType, R>(
  schema: S,
  fn: (actor: Actor, input: z.output<S>) => Promise<R>,
  opts: { permission?: SystemAction } = {},
): (input: z.input<S>) => Promise<ActionResult<R>> {
  return async (input) => {
    const h = await headers();
    return runWithRequestContext(
      {
        requestId: h.get("x-request-id") ?? randomUUID(),
        ipAddress: clientIp(h),
        userAgent: h.get("user-agent") ?? undefined,
      },
      async (): Promise<ActionResult<R>> => {
        try {
          const actor = await getActor();
          if (!actor) throw new UnauthorizedError();
          if (opts.permission) assertCan(actor, opts.permission);
          const parsed = schema.safeParse(input);
          if (!parsed.success) {
            const fieldErrors: Record<string, string> = {};
            for (const issue of parsed.error.issues) fieldErrors[issue.path.join(".") || "_"] ??= issue.message;
            return { ok: false, error: "Some fields need attention.", fieldErrors };
          }
          return { ok: true, data: await fn(actor, parsed.data) };
        } catch (err) {
          if (err instanceof AppError) return { ok: false, error: err.message };
          logger.error({ err }, "server action failed");
          return { ok: false, error: "Something went wrong. Try again, or contact IT if it keeps happening." };
        }
      },
    );
  };
}
