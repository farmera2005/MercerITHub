import { randomUUID } from "node:crypto";
import { getAuth } from "@/server/auth";
import { clientIp } from "@/server/net";
import { runWithRequestContext } from "@/server/request-context";

export const dynamic = "force-dynamic";

/** Better Auth endpoints (/api/auth/*), with our request context so audit events get IP and request id. */
function handler(request: Request): Promise<Response> {
  return runWithRequestContext(
    {
      requestId: request.headers.get("x-request-id") ?? randomUUID(),
      ipAddress: clientIp(request.headers),
      userAgent: request.headers.get("user-agent") ?? undefined,
    },
    async () => (await getAuth()).handler(request),
  );
}

export { handler as GET, handler as POST };
