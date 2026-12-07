import "server-only";
import { DONE, FINAL, STATUS_LABELS, TYPE_LABELS, ticketKey } from "@/features/tickets/state-machines";
import { accessOf } from "@/features/tickets/service/tickets";
import { can, rolesWith } from "@/server/authz";
import { db } from "@/server/db";
import { loadActor } from "@/server/load-actor";
import { loadSiteSettings } from "@/server/site";
import type { TicketCardView } from "./cards";

/**
 * A ticket as its Teams card shows it to one person (PLAN.md §13.1 D): what a requester sees in
 * the portal (public messages only), and the buttons their permissions allow.
 */

const RATE_DAYS = 7;

/** The address of a page in the browser (the internet address when remote access is on). */
export async function browserUrl(path: string): Promise<string> {
  return `${(await loadSiteSettings()).linkUrl}${path}`;
}

/** What the person sees as the status: the waiting states say who it's waiting for. */
export function statusForRequester(status: keyof typeof STATUS_LABELS, pendingReason: string | null): string {
  if (status === "PENDING") return pendingReason === "USER" ? "Waiting for your reply" : "On hold";
  if (status === "AWAITING_APPROVAL") return "Waiting for approval";
  if (status === "NEW") return "Received";
  return STATUS_LABELS[status];
}

export async function ticketCardView(ticketId: string, viewerId: string, note?: string): Promise<TicketCardView> {
  const [t, actor] = await Promise.all([
    db.ticket.findUnique({
      where: { id: ticketId },
      include: {
        participants: { select: { userId: true } },
        approvals: { select: { approverId: true, groupId: true } },
        assignee: { select: { name: true } },
        assignmentGroup: { select: { name: true } },
      },
    }),
    loadActor(viewerId),
  ]);
  if (!t) return { id: ticketId, key: "", title: "", gone: true } as TicketCardView;
  const key = ticketKey(t);
  const base = {
    id: t.id,
    key,
    title: t.title,
    typeLabel: TYPE_LABELS[t.type],
    url: await browserUrl(`/tickets/${key}`),
  };
  const access = accessOf(t);
  if (t.deletedAt || !actor || !can(actor, "ticket.view", access))
    return {
      ...base,
      statusLabel: "",
      done: false,
      final: true,
      updatedAt: t.updatedAt.toISOString(),
      canReply: false,
      canConfirm: false,
      canRate: false,
      gone: true,
    };
  const last = await db.ticketComment.findFirst({
    where: { ticketId: t.id, visibility: "PUBLIC", isSystem: false },
    orderBy: { createdAt: "desc" },
    select: { bodyText: true, createdAt: true, authorId: true, author: { select: { name: true, roles: true } } },
  });
  const done = DONE.includes(t.status);
  const final = FINAL.includes(t.status);
  const ratedLongAgo = !!t.csatAt && Date.now() - t.csatAt.getTime() > RATE_DAYS * 86_400_000;
  const updated = [t.updatedAt, last?.createdAt].filter((d): d is Date => !!d).sort((a, b) => +b - +a)[0]!;
  return {
    ...base,
    statusLabel: statusForRequester(t.status, t.pendingReason),
    done,
    final,
    withIt: t.assignee?.name ?? t.assignmentGroup?.name ?? undefined,
    updatedAt: updated.toISOString(),
    last: last
      ? {
          from:
            last.authorId === viewerId
              ? "You"
              : `${last.author?.name ?? "Someone"}${last.author?.roles.some((r) => rolesWith("tickets.work").includes(r)) ? " (IT)" : ""}`,
          text: last.bodyText,
          at: last.createdAt.toISOString(),
        }
      : undefined,
    resolution: t.resolutionNotes ?? undefined,
    canReply: !final && can(actor, "ticket.reply", access),
    canConfirm: done && can(actor, "ticket.confirm", access),
    canRate: (done || t.status === "CLOSED") && can(actor, "ticket.rate", access) && !ratedLongAgo,
    rating: t.csatScore,
    note,
  };
}
