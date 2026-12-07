import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FileText, Lock, Paperclip, Sparkles } from "lucide-react";
import { KbDraftBox } from "@/features/ai/components/kb-draft-box";
import { TicketAiPanel } from "@/features/ai/components/ticket-ai-panel";
import { kbDraftOptions } from "@/features/ai/kb-draft";
import { getTicketAiPanel } from "@/features/ai/ticket-panel";
import { pageUrl } from "@/features/docs/urls";
import { ninjaOneSourceOf } from "@/features/integrations/ninjaone/service";
import { PriorityBadge, SlaBadge, StatusBadge } from "@/features/tickets/components/badges";
import { ApprovalSteps } from "@/features/tickets/components/approval-steps";
import { DeleteTicketButton } from "@/features/tickets/components/delete-ticket-button";
import { TaskChecklist } from "@/features/tickets/components/approvals";
import { ChangePanel } from "@/features/tickets/components/change-panel";
import { CausedByProblems, ProblemPanel } from "@/features/tickets/components/problem-panel";
import { PropertiesPanel } from "@/features/tickets/components/properties-panel";
import { LinksPanel, RateTicket, SplitButton, TimePanel } from "@/features/tickets/components/ticket-widgets";
import { WorkArea } from "@/features/tickets/components/work-area";
import {
  listAgents,
  listAssignmentGroups,
  listCannedResponses,
  listCategoryTree,
  listServices,
} from "@/features/tickets/service/config";
import { mayDecide } from "@/features/tickets/service/catalog";
import { changeApprovalAccess, getChangeView } from "@/features/tickets/service/changes";
import { getTicketDetail, type TicketDetail } from "@/features/tickets/service/queries";
import { describeDue } from "@/features/tickets/service/sla";
import { DONE, FINAL, STATUS_LABELS, TYPE_LABELS, ticketKey } from "@/features/tickets/state-machines";
import { listSites } from "@/features/admin/sites";
import { formatBytes, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { getSetting } from "@/server/settings";
import { requireActor } from "@/server/session";

export async function generateMetadata({ params }: PageProps<"/tickets/[key]">): Promise<Metadata> {
  return { title: decodeURIComponent((await params).key) };
}

async function load(key: string) {
  const actor = await requireActor();
  try {
    return { actor, t: await getTicketDetail(actor, decodeURIComponent(key)) };
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
}

type Attachment = TicketDetail["attachments"][number];

function Files({ files }: { files: Attachment[] }) {
  if (!files.length) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-2 text-xs">
      {files.map((f) => (
        <li key={f.id}>
          <a
            href={`/api/files/${f.id}`}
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

/** Agents: the whole email a reply came from, when quoted history or a signature was cut. */
function FullEmail({ id, ticketKey: key }: { id?: string; ticketKey: string }) {
  if (!id) return null;
  return (
    <Link href={`/tickets/${key}/email/${id}`} className="text-muted-foreground mt-2 inline-block text-xs underline">
      Full email
    </Link>
  );
}

/** One ticket: the conversation on the left, properties and the rest on the right. */
export default async function TicketPage({ params, searchParams }: PageProps<"/tickets/[key]">) {
  const { key } = await params;
  const rate = Number((await searchParams).rate);
  const { actor, t } = await load(key);
  const now = new Date();
  const agent = t.internal;
  const [agents, groups, sites, services, categories, codes, canned] = agent
    ? await Promise.all([
        listAgents(),
        listAssignmentGroups(),
        listSites(),
        listServices(),
        listCategoryTree(),
        getSetting("tickets.resolutionCodes"),
        listCannedResponses(actor),
      ])
    : [[], [], [], [], [], [], []];
  // Triage and the rest are for employees' tickets, not IT's own problems and changes.
  const ai =
    agent && (t.type === "INCIDENT" || t.type === "SERVICE_REQUEST") && can(actor, "ai.ticketPanel")
      ? await getTicketAiPanel(actor, t.id)
      : null;
  const kb = agent && can(actor, "ai.kbDraft") ? await kbDraftOptions(actor, t.id) : null;
  const ninjaOne = t.channel === "IMPORT" ? await ninjaOneSourceOf(actor, t.id) : undefined;
  const done = DONE.includes(t.status);
  const internalRecord = t.type === "PROBLEM" || t.type === "CHANGE";
  const final = FINAL.includes(t.status);
  const tz = t.slas[0]?.policy.calendar.timezone ?? "America/New_York";
  const firstPending = t.approvals.find((a) => a.status === "PENDING")?.step;
  const change = t.type === "CHANGE" && agent ? await getChangeView(db, t.id) : null;
  // A change's approvals: the group decides, never whoever raised or implements it.
  const pendingRow = t.approvals.find((a) => a.status === "PENDING");
  const decideChange =
    t.type === "CHANGE" && pendingRow
      ? can(actor, "approval.decide", await changeApprovalAccess(db, pendingRow, t))
      : false;

  return (
    <div className="mx-auto grid max-w-screen-2xl gap-6 p-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <main className="grid min-w-0 content-start gap-4">
        <div className="grid gap-2">
          <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
            {agent ? (
              <Link href="/tickets" className="hover:underline">
                Tickets
              </Link>
            ) : (
              <Link href="/portal" className="hover:underline">
                My tickets
              </Link>
            )}
            <span>›</span>
            <span className="font-mono" data-testid="ticket-key">
              {t.key}
            </span>
            <span>· {TYPE_LABELS[t.type]}</span>
            {ninjaOne && (
              <span data-testid="ticket-ninjaone">
                · from{" "}
                {ninjaOne.url ? (
                  <a href={ninjaOne.url} target="_blank" rel="noreferrer" className="hover:underline">
                    NinjaOne #{ninjaOne.number}
                  </a>
                ) : (
                  <>NinjaOne #{ninjaOne.number}</>
                )}
              </span>
            )}
          </div>
          <h1 className="text-2xl font-semibold" data-testid="ticket-title">
            {t.title}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={t.status} pendingReason={t.pendingReason} />
            {agent && <PriorityBadge priority={t.priority} />}
            {t.isMajorIncident && (
              <span className="bg-danger rounded px-2 py-0.5 text-xs font-medium text-white">Major incident</span>
            )}
            {agent && t.slas.map((c) => <SlaBadge key={c.kind} clock={c} now={now} />)}
            {t.mergedInto && (
              <span className="text-sm">
                Merged into{" "}
                <Link className="underline" href={`/tickets/${ticketKey(t.mergedInto)}`}>
                  {ticketKey(t.mergedInto)}
                </Link>
              </span>
            )}
          </div>
        </div>

        {change && <ChangePanel changeKey={t.key} status={t.status} view={change} canEdit={t.canUpdate} />}
        {t.problem && (
          <ProblemPanel
            key={t.updatedAt.toISOString()}
            problemId={t.id}
            editable={t.canUpdate && !final}
            rootCause={t.problem.rootCause}
            workaround={t.problem.workaround}
            knownErrorPage={t.problem.knownErrorPage}
            incidents={t.problem.incidents}
          />
        )}
        <CausedByProblems problems={t.causedBy} />

        {ai?.features.summaries && ai.summary && (
          <section className="bg-muted/40 rounded-lg border p-3 text-sm" aria-label="Summary" data-testid="ai-summary">
            <h2 className="text-muted-foreground mb-1 flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase">
              <Sparkles className="text-primary size-3.5" aria-hidden /> Summary
              <span className="font-normal tracking-normal normal-case">· AI-generated</span>
            </h2>
            <p>{ai.summary}</p>
          </section>
        )}

        <ol className="grid gap-3" data-testid="conversation">
          <li className="rounded-lg border p-4">
            <div className="text-muted-foreground mb-2 text-xs">
              <span className="text-foreground font-medium">{t.requester.name}</span>
              {t.onBehalfOf && <> for {t.onBehalfOf.name}</>} · {formatDateTime(t.createdAt)} · via{" "}
              {t.channel.toLowerCase().replace("_", "-")}
            </div>
            {t.descriptionHtml ? (
              <div className="rich-text text-sm" dangerouslySetInnerHTML={{ __html: t.descriptionHtml }} />
            ) : (
              <p className="text-muted-foreground text-sm">No description.</p>
            )}
            <Files files={t.attachments} />
            <FullEmail id={t.originals.find((o) => !o.commentId)?.id} ticketKey={t.key} />
          </li>
          {t.comments.map((c) => {
            const note = c.visibility === "INTERNAL";
            return (
              <li
                key={c.id}
                className={cn(
                  "rounded-lg border p-4",
                  note && "border-warning/40 bg-warning-muted/50",
                  c.isSystem && "bg-muted/40 py-2",
                )}
                data-testid={note ? "internal-note" : "reply"}
              >
                <div className="text-muted-foreground mb-2 flex flex-wrap items-center gap-x-2 text-xs">
                  {note && (
                    <span className="text-warning inline-flex items-center gap-1 font-medium">
                      <Lock className="size-3" aria-hidden /> Internal note
                    </span>
                  )}
                  <span className="text-foreground font-medium">{c.author?.name ?? "Email"}</span>
                  <span>{formatDateTime(c.createdAt)}</span>
                  {c.channel !== "PORTAL" && <span>via {c.channel.toLowerCase()}</span>}
                  {agent && !c.isSystem && !c.splitToTicketId && !final && (
                    <span className="ml-auto">
                      <SplitButton commentId={c.id} suggestion={c.bodyText.slice(0, 80)} />
                    </span>
                  )}
                  {c.splitToTicketId && <span className="ml-auto">split into a new ticket</span>}
                </div>
                <div className="rich-text text-sm" dangerouslySetInnerHTML={{ __html: c.bodyHtml }} />
                <Files files={c.attachments} />
                <FullEmail id={t.originals.find((o) => o.commentId === c.id)?.id} ticketKey={t.key} />
              </li>
            );
          })}
          {(done || final) && t.resolutionNotes && (
            <li className="border-primary/30 bg-primary/5 rounded-lg border p-4 text-sm" data-testid="resolution">
              <div className="text-muted-foreground mb-1 text-xs">
                {t.status === "REJECTED" ? "Rejected" : "Resolved"}
                {t.resolutionCode && <> · {t.resolutionCode}</>}
                {t.resolvedBy && <> · {t.resolvedBy.name}</>} · {formatDateTime(t.resolvedAt ?? t.closedAt)}
              </div>
              <p className="whitespace-pre-wrap">{t.resolutionNotes}</p>
            </li>
          )}
        </ol>

        {final ? (
          t.canReply && !agent ? (
            <p className="text-muted-foreground text-sm">This ticket is closed. A reply below starts a new one.</p>
          ) : (
            <p className="text-muted-foreground text-sm">This ticket is closed.</p>
          )
        ) : null}
        {(t.canReply || t.canNote) && !(final && agent) && (
          <WorkArea
            ticketId={t.id}
            canNote={t.canNote}
            showPresence={agent}
            agents={agents.filter((a) => a.id !== actor.userId)}
            canned={canned.map((c) => ({ id: c.id, title: c.title, shortcut: c.shortcut, bodyHtml: c.bodyHtml }))}
            placeholder={done ? "Still not working? Reply and it reopens." : undefined}
            notesOnly={internalRecord}
          />
        )}
      </main>

      <aside className="grid content-start gap-5" aria-label="Ticket details">
        {!agent && (done || t.status === "CLOSED") && t.canRate && (
          <RateTicket
            ticketId={t.id}
            score={t.csatScore}
            suggested={Number.isInteger(rate) && rate >= 1 && rate <= 5 ? rate : null}
          />
        )}
        <section className="grid gap-1 text-sm">
          <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
            {internalRecord ? "Raised by" : "Requester"}
          </h3>
          <p className="font-medium">{t.requester.name}</p>
          <p className="text-muted-foreground text-xs">
            {[t.requester.jobTitle, t.requester.department, t.requester.site?.name].filter(Boolean).join(" · ")}
          </p>
          {agent && (
            <p className="text-muted-foreground text-xs">
              {t.requester.email}
              {t.requester.phone && <> · {t.requester.phone}</>}
            </p>
          )}
          {t.participants.length > 0 && (
            <p className="text-muted-foreground text-xs">
              Copied: {t.participants.map((p) => p.user?.name ?? p.email).join(", ")}
            </p>
          )}
        </section>
        <ApprovalSteps
          steps={t.approvals.map((a) => ({
            id: a.id,
            step: a.step,
            status: a.status,
            who: a.approver?.name ?? (a.group ? `anyone in ${a.group.name}` : "—"),
            decidedBy: a.decidedBy?.name ?? null,
            decidedAt: a.decidedAt,
            comment: a.comment,
            decideHref:
              a.status === "PENDING" &&
              a.step === firstPending &&
              (t.type === "CHANGE" ? decideChange : mayDecide(actor, a))
                ? `/approvals/${a.id}`
                : null,
          }))}
        />
        {agent && t.tasks.length > 0 && (
          <TaskChecklist
            editable={t.canUpdate && !final}
            tasks={t.tasks.map((x) => ({ id: x.id, title: x.title, isDone: x.isDone, doneBy: x.doneBy?.name ?? null }))}
          />
        )}
        {ai && (ai.features.triage || ai.features.panel || ai.features.duplicates) && (
          <TicketAiPanel ticketId={t.id} ticketKey={t.key} initial={ai} editable={t.canUpdate && !final} />
        )}
        {agent ? (
          <PropertiesPanel
            key={t.updatedAt.toISOString()}
            t={{
              id: t.id,
              type: t.type,
              status: t.status,
              impact: t.impact,
              impactConfirmed: t.impactConfirmed,
              urgency: t.urgency,
              seasonalBoost: t.seasonalBoost,
              isMajorIncident: t.isMajorIncident,
              assigneeId: t.assigneeId,
              assignmentGroupId: t.assignmentGroupId,
              siteId: t.siteId,
              serviceId: t.serviceId,
              categoryId: t.categoryId,
              subcategoryId: t.subcategoryId,
            }}
            o={{
              agents,
              groups: groups
                .filter((g) => g.isActive || g.id === t.assignmentGroupId)
                .map((g) => ({ id: g.id, name: g.name })),
              sites: sites.filter((s) => s.isActive || s.id === t.siteId).map((s) => ({ id: s.id, name: s.name })),
              services: services
                .filter((s) => s.isActive || s.id === t.serviceId)
                .map((s) => ({ id: s.id, name: s.name })),
              categories: categories
                .filter((c) => c.isActive || c.id === t.categoryId)
                .map((c) => ({
                  id: c.id,
                  name: c.name,
                  children: c.children
                    .filter((x) => x.isActive || x.id === t.subcategoryId)
                    .map((x) => ({ id: x.id, name: x.name })),
                })),
              resolutionCodes: codes,
              openIncidents: t.problem?.incidents.filter((i) => !DONE.includes(i.status) && !FINAL.includes(i.status))
                .length,
              moves: change?.moves,
            }}
          />
        ) : (
          <section className="grid gap-1 text-sm" data-testid="requester-summary">
            <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Progress</h3>
            <ol className="border-muted mt-1 grid gap-2 border-l-2 pl-3" data-testid="timeline">
              {t.timeline.map((e, i) => (
                <li key={i} className="relative">
                  <span
                    aria-hidden
                    className={cn(
                      "absolute top-1.5 -left-[17px] size-2 rounded-full",
                      i === t.timeline.length - 1 ? "bg-primary" : "bg-muted-foreground/40",
                    )}
                  />
                  <span className={cn("text-sm", i === t.timeline.length - 1 && "font-medium")}>
                    {STATUS_LABELS[e.status]}
                  </span>
                  <span className="text-muted-foreground block text-xs">{formatDateTime(e.at)}</span>
                </li>
              ))}
            </ol>
            {!t.assignee && !final && (
              <p className="text-muted-foreground text-xs">Waiting for someone in IT to pick it up.</p>
            )}
            {t.assignee && <p className="text-muted-foreground text-xs">Being handled by {t.assignee.name}</p>}
            {t.assignmentGroup && <p className="text-muted-foreground text-xs">Team: {t.assignmentGroup.name}</p>}
            <p className="text-muted-foreground text-xs">Opened {formatDateTime(t.createdAt)}</p>
          </section>
        )}

        {agent && t.slas.length > 0 && (
          <section className="grid gap-1 text-sm" data-testid="sla">
            <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
              SLA · {t.slas[0]!.policy.name}
            </h3>
            {t.slas
              .sort((a, b) => a.kind.localeCompare(b.kind))
              .reverse()
              .map((c) => (
                <div key={c.kind} className="flex items-center justify-between gap-2">
                  <SlaBadge clock={c} now={now} />
                  {c.dueAt && !c.metAt && (
                    <span className="text-muted-foreground text-xs">{describeDue(c.dueAt, tz)}</span>
                  )}
                </div>
              ))}
            <details className="text-xs">
              <summary className="text-muted-foreground cursor-pointer">SLA history ({t.slaEvents.length})</summary>
              <ul className="mt-1 grid gap-0.5">
                {t.slaEvents.map((e) => (
                  <li key={e.id}>
                    {formatDateTime(e.occurredAt)} · {e.kind.toLowerCase()} {e.event.toLowerCase()}
                    {e.dueAt && <> → due {formatDateTime(e.dueAt)}</>}
                  </li>
                ))}
              </ul>
            </details>
          </section>
        )}

        {agent && (
          <LinksPanel
            ticketId={t.id}
            editable={t.canUpdate && !final}
            links={[
              ...t.linksOut.map((l) => ({
                id: l.id,
                kind: l.kind,
                direction: "out" as const,
                ticket: { key: ticketKey(l.to), title: l.to.title, status: l.to.status },
              })),
              ...t.linksIn.map((l) => ({
                id: l.id,
                kind: l.kind,
                direction: "in" as const,
                ticket: { key: ticketKey(l.from), title: l.from.title, status: l.from.status },
              })),
            ]}
            parent={t.parent ? { key: ticketKey(t.parent), title: t.parent.title } : null}
            childTickets={t.children.map((c) => ({ key: ticketKey(c), title: c.title }))}
            pages={t.pageLinks.map((l) => ({
              linkId: l.id,
              title: l.page.title,
              url: pageUrl(l.page.book.slug, l.page.slug) + (l.anchor ? `#${l.anchor}` : ""),
            }))}
          />
        )}
        {!agent && t.pageLinks.length > 0 && (
          <section className="grid gap-1 text-sm">
            <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Helpful articles</h3>
            {t.pageLinks.map((l) => (
              <Link
                key={l.id}
                className="inline-flex items-center gap-1 underline"
                href={pageUrl(l.page.book.slug, l.page.slug)}
              >
                <FileText className="size-3.5" aria-hidden /> {l.page.title}
              </Link>
            ))}
          </section>
        )}

        {kb && <KbDraftBox ticketId={t.id} options={kb} />}

        {agent && (
          <TimePanel
            ticketId={t.id}
            me={actor.userId}
            entries={t.timeEntries.map((e) => ({
              id: e.id,
              minutes: e.minutes,
              note: e.note,
              workedOn: e.workedOn.toISOString(),
              user: e.user,
            }))}
          />
        )}

        {agent && (
          <details className="text-sm" data-testid="activity">
            <summary className="text-muted-foreground cursor-pointer text-xs font-semibold tracking-wide uppercase">
              History ({t.activity.length})
            </summary>
            <ul className="mt-2 grid gap-1 text-xs">
              {t.activity.map((a) => (
                <li key={a.id}>
                  <span className="text-muted-foreground">{formatDateTime(a.occurredAt)}</span>{" "}
                  {a.actor?.name ?? "System"}: {a.summary ?? a.action}
                </li>
              ))}
            </ul>
          </details>
        )}
        {can(actor, "tickets.delete") && <DeleteTicketButton id={t.id} ticketKey={t.key} />}
      </aside>
    </div>
  );
}
