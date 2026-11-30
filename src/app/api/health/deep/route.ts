import { deepHealth } from "@/features/admin/health";

export const dynamic = "force-dynamic";

/** Dependency health for SolarWinds. 200 when ok or degraded, 503 when a critical check is down. */
export async function GET() {
  const report = await deepHealth();
  return Response.json(report, {
    status: report.status === "down" ? 503 : 200,
    headers: { "cache-control": "no-store" },
  });
}
