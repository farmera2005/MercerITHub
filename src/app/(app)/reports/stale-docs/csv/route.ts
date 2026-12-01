import { staleReport } from "@/features/docs/service/metadata";
import { csvRow } from "@/lib/csv";
import { businessToday, isoDay } from "@/lib/format";
import { can } from "@/server/authz";
import { baseUrlFor } from "@/server/site";
import { getActor } from "@/server/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const actor = await getActor();
  if (!actor || !can(actor, "docs.staleReport")) return new Response("Not found", { status: 404 });
  const includeUndated = new URL(request.url).searchParams.get("undated") === "1";
  const rows = await staleReport(actor, { includeUndated });
  const origin = await baseUrlFor(request.headers);
  let body = csvRow(["owner", "owner_email", "page", "book", "review_due", "last_reviewed", "status", "url"]);
  for (const r of rows) {
    body += csvRow([
      r.owner?.name ?? "",
      r.owner?.email ?? "",
      r.title,
      r.book.name,
      r.reviewDueAt ? isoDay(r.reviewDueAt) : "",
      r.lastReviewedAt ? businessToday(r.lastReviewedAt) : "",
      r.status,
      origin + r.url,
    ]);
  }
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="stale-docs-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
