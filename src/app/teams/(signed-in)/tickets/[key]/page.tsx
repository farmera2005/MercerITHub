import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FileText, Paperclip } from "lucide-react";
import { pageUrl } from "@/features/docs/urls";
import { ApprovalSteps } from "@/features/tickets/components/approval-steps";
import { StatusBadge } from "@/features/tickets/components/badges";
import { portalLinks } from "@/features/tickets/portal-links";
import { RateTicket } from "@/features/tickets/components/ticket-widgets";
import { WorkArea } from "@/features/tickets/components/work-area";
import { getTicketDetail, type TicketDetail } from "@/features/tickets/service/queries";
import { DONE, FINAL, STATUS_LABELS, TYPE_LABELS } from "@/features/tickets/state-machines";
import { formatBytes, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { NotFoundError } from "@/server/errors";
import { requireTeamsActor } from "@/server/session";

export async function generateMetadata({ params }: PageProps<"/teams/tickets/[key]">): Promise<Metadata> {
  return { title: decodeURIComponent((await params).key) };
}

const links = portalLinks("teams");

function Files({ files }: { files: TicketDetail["attachments"] }) {
  if (!files.length) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-2 text-xs">
      {files.map((f) => (
        <li key={f.id}>
          <a
            href={links.file(f.id)}
            className="bg-muted hover:bg-accent inline-flex items-center gap-1 rounded px-2 py-1"
            data-testid="ticket-file"
          >
            <Paperclip className="size-3" aria-hidden />
            {f.filename} <span className="text-muted-foreground">{formatBytes(Number(f.sizeBytes))}</span>
            {f.scanStatus !== "CLEAN" && <span className="text-warning">({f.scanStatus.toLowerCase()})</span>}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** A ticket in the tab: what the requester sees on the portal's ticket page, in one column. */
export default async function TeamsTicketPage({ params, searchParams }: PageProps<"/teams/tickets/[key]">) {
  const actor = await requireTeamsActor();
  const { key } = await params;
  const created = (await searchParams).created === "1";
  let t: TicketDetail;
  try {
    t = await getTicketDetail(actor, decodeURIComponent(key));
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const done = DONE.includes(t.status);
  const final = FINAL.includes(t.status);

  return (
    <main className="mx-auto grid max-w-3xl content-start gap-4 p-4 sm:p-6">
      <div className="grid gap-2">
        <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
          <Link href="/teams/tickets" className="hover:underline">
            My tickets
          </Link>
          <span>›</span>
          <span className="font-mono" data-testid="ticket-key">
            {t.key}
          </span>
          <span>· {TYPE_LABELS[t.type]}</span>
        </div>
        <h1 className="text-xl font-semibold" data-testid="ticket-title">
          {t.title}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={t.status} pendingReason={t.pendingReason} />
          {t.assignee && !final && (
            <span className="text-muted-foreground text-xs">Being handled by {t.assignee.name}</span>
          )}
          {!t.assignee && !final && (
            <span className="text-muted-foreground text-xs">Waiting for someone in IT to pick it up</span>
          )}
        </div>
        {created && (
          <p className="border-primary/30 bg-primary/5 rounded-lg border p-3 text-sm" role="status">
            Sent to IT as {t.key}. You’ll hear back here, in your chat with IT Hub and by email.
          </p>
        )}
      </div>

      {!done && !final && t.timeline.length > 1 && (
        <ol className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 text-xs" data-testid="timeline">
          {t.timeline.map((e, i) => (
            <li key={i} className={cn(i === t.timeline.length - 1 && "text-foreground font-medium")}>
              {STATUS_LABELS[e.status]} · {formatDateTime(e.at)}
            </li>
          ))}
        </ol>
      )}

      {(done || t.status === "CLOSED") && t.canRate && <RateTicket ticketId={t.id} score={t.csatScore} />}

      <ol className="grid gap-3" data-testid="conversation">
        <li className="rounded-lg border p-4">
          <div className="text-muted-foreground mb-2 text-xs">
            <span className="text-foreground font-medium">{t.requester.name}</span>
            {t.onBehalfOf && <> for {t.onBehalfOf.name}</>} · {formatDateTime(t.createdAt)}
          </div>
          {t.descriptionHtml ? (
            <div className="rich-text text-sm" dangerouslySetInnerHTML={{ __html: t.descriptionHtml }} />
          ) : (
            <p className="text-muted-foreground text-sm">No description.</p>
          )}
          <Files files={t.attachments} />
        </li>
        {t.comments.map((c) => (
          <li key={c.id} className="rounded-lg border p-4" data-testid="reply">
            <div className="text-muted-foreground mb-2 flex flex-wrap items-center gap-x-2 text-xs">
              <span className="text-foreground font-medium">{c.author?.name ?? "Email"}</span>
              <span>{formatDateTime(c.createdAt)}</span>
            </div>
            <div className="rich-text text-sm" dangerouslySetInnerHTML={{ __html: c.bodyHtml }} />
            <Files files={c.attachments} />
          </li>
        ))}
        {(done || final) && t.resolutionNotes && (
          <li className="border-primary/30 bg-primary/5 rounded-lg border p-4 text-sm" data-testid="resolution">
            <div className="text-muted-foreground mb-1 text-xs">
              {t.status === "REJECTED" ? "Rejected" : "Resolved"}
              {t.resolvedBy && <> · {t.resolvedBy.name}</>} · {formatDateTime(t.resolvedAt ?? t.closedAt)}
            </div>
            <p className="whitespace-pre-wrap">{t.resolutionNotes}</p>
          </li>
        )}
      </ol>

      {final && (
        <p className="text-muted-foreground text-sm">
          {t.canReply ? "This ticket is closed. A reply below starts a new one." : "This ticket is closed."}
        </p>
      )}
      {t.canReply && (
        <WorkArea
          ticketId={t.id}
          canNote={false}
          showPresence={false}
          agents={[]}
          canned={[]}
          placeholder={done ? "Still not working? Reply and it reopens." : undefined}
        />
      )}

      <ApprovalSteps
        steps={t.approvals.map((a) => ({
          id: a.id,
          step: a.step,
          status: a.status,
          who: a.approver?.name ?? (a.group ? `anyone in ${a.group.name}` : "—"),
          decidedBy: a.decidedBy?.name ?? null,
          decidedAt: a.decidedAt,
          comment: a.comment,
          decideHref: null,
        }))}
      />

      {t.pageLinks.length > 0 && (
        <section className="grid gap-1 text-sm">
          <h2 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Helpful articles</h2>
          {t.pageLinks.map((l) => (
            <a
              key={l.id}
              className="inline-flex items-center gap-1 underline"
              href={pageUrl(l.page.book.slug, l.page.slug)}
              target="_blank"
              rel="noreferrer"
            >
              <FileText className="size-3.5" aria-hidden /> {l.page.title}
            </a>
          ))}
        </section>
      )}
    </main>
  );
}
