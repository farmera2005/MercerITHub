import { randomUUID } from "node:crypto";
import { z } from "zod";
import { signInToTab, TabSignInError } from "@/features/integrations/teams/tab-sign-in";
import { assertSameOrigin } from "@/server/api";
import { AppError } from "@/server/errors";
import { clientIp } from "@/server/net";
import { runWithRequestContext } from "@/server/request-context";
import { teamsSessionCookie, teamsSessionToken } from "@/server/teams-session";

export const dynamic = "force-dynamic";

const Body = z.object({ token: z.string().min(20).max(16_384) });

/**
 * The tab's sign-in (PLAN.md §13.2 "The tab"): the page at /teams/tab sends the Teams single
 * sign-on token here, and gets the tab's session cookie back. Under /teams, so it's reachable
 * through the Cloudflare Access bypass for the tab; only from IT Hub's own pages (CSRF).
 */
export async function POST(request: Request) {
  return runWithRequestContext(
    {
      requestId: request.headers.get("x-request-id") ?? randomUUID(),
      ipAddress: clientIp(request.headers),
      userAgent: request.headers.get("user-agent") ?? undefined,
    },
    async () => {
      try {
        await assertSameOrigin(request);
        const body = Body.safeParse(await request.json().catch(() => null));
        if (!body.success) return Response.json({ error: "Your Teams sign-in couldn't be checked." }, { status: 400 });
        const { userId } = await signInToTab(body.data.token);
        return Response.json(
          { ok: true },
          { headers: { "set-cookie": teamsSessionCookie(teamsSessionToken(userId)), "cache-control": "no-store" } },
        );
      } catch (err) {
        if (err instanceof TabSignInError) return Response.json({ error: err.message }, { status: err.status });
        if (err instanceof AppError) return Response.json({ error: err.message }, { status: err.status });
        return Response.json({ error: "Something went wrong signing you in. Try again." }, { status: 500 });
      }
    },
  );
}
