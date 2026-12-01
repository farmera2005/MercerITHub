import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ApprovalDecision } from "@/features/tickets/components/approvals";
import { ApprovalSteps } from "@/features/tickets/components/approval-steps";
import { StatusBadge } from "@/features/tickets/components/badges";
import { getApproval } from "@/features/tickets/service/catalog";
import { formatDateTime } from "@/lib/format";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Approval" };

/**
 * One approval. The approval email links here (`?via=email`), behind Microsoft sign-in; the
 * decision is made on this page, never by the link itself (proposal C).
 */
export default async function ApprovalPage({ params, searchParams }: PageProps<"/approvals/[id]">) {
  const actor = await requireActor();
  const { id } = await params;
  const via = (await searchParams).via === "email" ? "EMAIL" : "PORTAL";
  let a;
  try {
    a = await getApproval(actor, id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const t = a.ticket;
  const firstPending = t.approvals.find((x) => x.status === "PENDING")?.step;
  const current = a.status === "PENDING" && firstPending === a.step;
  return (
    <main className="mx-auto grid max-w-3xl gap-6 p-6">
      <div className="grid gap-2">
        <div className="text-muted-foreground text-sm">
          <Link href="/approvals" className="hover:underline">
            Approvals
          </Link>{" "}
          ›{" "}
          <Link href={`/tickets/${a.key}`} className="font-mono hover:underline">
            {a.key}
          </Link>
        </div>
        <h1 className="text-2xl font-semibold" data-testid="approval-title">
          {t.title}
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <StatusBadge status={t.status} />
          <span className="text-muted-foreground">
            {t.catalogItem?.name ?? "Request"} from {t.requester.name}
            {t.requester.jobTitle && <> ({t.requester.jobTitle})</>}
            {t.onBehalfOf && <> for {t.onBehalfOf.name}</>} · {formatDateTime(t.createdAt)}
          </span>
        </div>
      </div>

      <section className="rounded-lg border p-4" aria-label="The request">
        {t.descriptionHtml ? (
          <div className="rich-text text-sm" dangerouslySetInnerHTML={{ __html: t.descriptionHtml }} />
        ) : (
          <p className="text-muted-foreground text-sm">No details.</p>
        )}
      </section>

      <ApprovalSteps
        steps={t.approvals.map((s) => ({
          id: s.id,
          step: s.step,
          status: s.status,
          who: s.approver?.name ?? (s.group ? `anyone in ${s.group.name}` : "—"),
          decidedBy: s.decidedBy?.name ?? null,
          decidedAt: s.decidedAt,
          comment: s.comment,
        }))}
      />

      {current && a.canDecide ? (
        <ApprovalDecision approvalId={a.id} via={via} />
      ) : (
        <p className="text-muted-foreground text-sm" data-testid="approval-state">
          {a.status === "PENDING"
            ? current
              ? `Waiting for ${a.approver?.name ?? a.group?.name ?? "the approver"}.`
              : "An earlier step has to be decided first."
            : `${a.status === "APPROVED" ? "Approved" : a.status === "REJECTED" ? "Rejected" : "Cancelled"}${
                a.decidedBy ? ` by ${a.decidedBy.name}` : ""
              }${a.decidedAt ? `, ${formatDateTime(a.decidedAt)}` : ""}.`}
        </p>
      )}
    </main>
  );
}
