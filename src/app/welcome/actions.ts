"use server";

import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { z } from "zod";
import { claimInstall, type ClaimInput, type ClaimResult } from "@/features/admin/first-run";
import type { ActionResult } from "@/server/actions";
import { AppError } from "@/server/errors";
import { logger } from "@/server/logger";
import { clientIp } from "@/server/net";
import { runWithRequestContext } from "@/server/request-context";

/**
 * The one server action that needs no sign-in: creating the first admin on a brand-new install.
 * claimInstall() refuses once anyone with admin rights has signed in. Next.js checks the
 * request's Origin against its Host for server actions.
 */
export async function claimInstallAction(input: ClaimInput): Promise<ActionResult<ClaimResult>> {
  const h = await headers();
  const ip = clientIp(h);
  return runWithRequestContext(
    { requestId: h.get("x-request-id") ?? randomUUID(), ipAddress: ip, userAgent: h.get("user-agent") ?? undefined },
    async (): Promise<ActionResult<ClaimResult>> => {
      try {
        return { ok: true, data: await claimInstall(input, ip) };
      } catch (err) {
        if (err instanceof z.ZodError) {
          const fieldErrors: Record<string, string> = {};
          for (const issue of err.issues) fieldErrors[issue.path.join(".") || "_"] ??= issue.message;
          return { ok: false, error: "Some fields need attention.", fieldErrors };
        }
        if (err instanceof AppError) return { ok: false, error: err.message };
        logger.error({ err }, "creating the first admin failed");
        return { ok: false, error: "Something went wrong. Try again." };
      }
    },
  );
}
