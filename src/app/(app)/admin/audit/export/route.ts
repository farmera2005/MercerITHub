import { AuditQuery, auditCsvStream } from "@/features/admin/audit";
import { can } from "@/server/authz";
import { getActor } from "@/server/session";

export const dynamic = "force-dynamic";

/** CSV export of the audit log with the same filters as the page. */
export async function GET(request: Request) {
  const actor = await getActor();
  if (!can(actor, "admin.audit")) return new Response("Not found", { status: 404 });
  const raw = Object.fromEntries([...new URL(request.url).searchParams].filter(([, v]) => v !== ""));
  const query = AuditQuery.parse(raw);
  return new Response(auditCsvStream(query), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="audit-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
