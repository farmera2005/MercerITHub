export const dynamic = "force-dynamic";

/** Liveness: the process is up and serving. Dependency checks live in /api/health/deep. */
export async function GET() {
  return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}
