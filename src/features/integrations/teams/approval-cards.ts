import "server-only";
import { CHANGE_TYPE_LABELS, listWords, RISK_LABELS } from "@/features/tickets/change-rules";
import { mayDecide } from "@/features/tickets/service/catalog";
import { changeApprovalAccess, openApprovalOf } from "@/features/tickets/service/changes";
import { STATUS_LABELS, ticketKey } from "@/features/tickets/state-machines";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { loadActor } from "@/server/load-actor";
import { logger } from "@/server/logger";
import { approvalCard, noticeCard, type ApprovalCardView } from "./cards";
import { postOrUpdate, updatePostedCard } from "./posted-cards";
import { TeamsOffError } from "./send";
import { browserUrl } from "./ticket-view";

/**
 * Approval cards (PLAN.md §13.1 F, §13.2 "Cards"): an approval that needs someone is sent to
 * their chat with the bot as a card with Approve and Reject, decided through the same service as
 * the approval page (bot.ts). Each card is drawn for the person whose chat it's in, and redrawn
 * whenever the request or change moves, so everyone it was sent to sees who decided.
 */

/** ISO time for the card (Teams formats it in the person's time zone). */
const iso = (d: Date) => d.toISOString();

export async function approvalCardView(
  approvalId: string,
  viewerId: string,
  note?: string,
): Promise<ApprovalCardView | null> {
  const a = await db.approval.findUnique({
    where: { id: approvalId },
    include: {
      decidedBy: { select: { name: true } },
      group: { select: { name: true } },
      ticket: {
        include: {
          requester: { select: { name: true } },
          onBehalfOf: { select: { name: true } },
          assignee: { select: { name: true } },
          catalogItem: { select: { name: true } },
          changeDetails: true,
        },
      },
    },
  });
  if (!a) return null;
  const t = a.ticket;
  const key = ticketKey(t);
  const change = t.type === "CHANGE" ? t.changeDetails : null;
  const base = {
    approvalId: a.id,
    key,
    title: t.title,
    typeLabel: change ? `${CHANGE_TYPE_LABELS[change.changeType]} change` : (t.catalogItem?.name ?? "Request"),
    requestedBy: t.onBehalfOf ? `${t.requester.name} for ${t.onBehalfOf.name}` : t.requester.name,
    risk: change?.riskLevel ? RISK_LABELS[change.riskLevel] : undefined,
    window:
      change?.plannedStart && change.plannedEnd
        ? { start: iso(change.plannedStart), end: iso(change.plannedEnd) }
        : undefined,
    implementer: change ? t.assignee?.name : undefined,
    summary: (change ? change.reason : t.descriptionText) || undefined,
    url: await browserUrl(`/approvals/${a.id}`),
    note,
  };
  const closed = (line: string): ApprovalCardView => ({ ...base, state: { kind: "closed", line } });
  if (t.deletedAt) return closed("This isn't waiting for approval any more: it was deleted.");
  const actor = await loadActor(viewerId);
  if (!actor) return closed("Your IT Hub account is turned off.");

  if (change) {
    // A change's round: one approval, or two for High risk (one link, one card).
    const round = await db.approval.findMany({
      where: { ticketId: t.id, step: a.step },
      include: { decidedBy: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    });
    const rejected = round.find((r) => r.status === "REJECTED");
    if (rejected)
      return {
        ...base,
        state: {
          kind: "decided",
          decision: "REJECTED",
          by: rejected.decidedBy?.name ?? "someone",
          at: iso(rejected.decidedAt ?? rejected.updatedAt),
          comment: rejected.comment ?? undefined,
        },
      };
    const approved = round.filter((r) => r.status === "APPROVED");
    const names = listWords(approved.map((r) => r.decidedBy?.name ?? "someone"));
    if (approved.length === round.length) {
      const last = approved.at(-1)!;
      return {
        ...base,
        state: { kind: "decided", decision: "APPROVED", by: names, at: iso(last.decidedAt ?? last.updatedAt) },
      };
    }
    const open = await openApprovalOf(db, a);
    if (!open || t.status !== "AWAITING_APPROVAL")
      return closed(`This isn't waiting for approval any more (it's ${STATUS_LABELS[t.status].toLowerCase()}).`);
    const progress = approved.length ? `Approved by ${names} (${approved.length} of ${round.length})` : undefined;
    const access = await changeApprovalAccess(db, open, t);
    if (can(actor, "approval.decide", access)) return { ...base, progress, state: { kind: "open" } };
    const line = approved.some((r) => r.decidedById === viewerId)
      ? `You approved it. It needs one more approval from someone else${a.group ? ` in ${a.group.name}` : ""}.`
      : viewerId === t.requesterId || viewerId === t.assigneeId
        ? "You can't decide a change you raised or implement."
        : "Someone else decides this one.";
    return { ...base, progress, state: { kind: "waiting", line } };
  }

  if (a.status === "APPROVED" || a.status === "REJECTED")
    return {
      ...base,
      state: {
        kind: "decided",
        decision: a.status,
        by: a.decidedBy?.name ?? "someone",
        at: iso(a.decidedAt ?? a.updatedAt),
        comment: a.comment ?? undefined,
      },
    };
  if (a.status !== "PENDING" || t.status !== "AWAITING_APPROVAL")
    return closed("This isn't waiting for approval any more.");
  const earlier = await db.approval.count({ where: { ticketId: t.id, status: "PENDING", step: { lt: a.step } } });
  if (earlier) return { ...base, state: { kind: "waiting", line: "An earlier approval step is still waiting." } };
  if (!mayDecide(actor, a)) return { ...base, state: { kind: "waiting", line: "Someone else decides this one." } };
  return { ...base, state: { kind: "open" } };
}

/** A card for an approval that's gone (deleted with its ticket). */
const goneCard = () => noticeCard(["This approval isn't needed any more."]);

/** Worker (`teams:approvalCard`): the approval's card, sent to the person's chat with the bot. */
export async function sendApprovalCard(approvalId: string, userId: string): Promise<void> {
  const chat = await db.teamsConversationRef.findFirst({ where: { userId }, select: { id: true } });
  if (!chat) return; // the app was uninstalled since
  const view = await approvalCardView(approvalId, userId);
  if (!view || view.state.kind === "closed") return; // decided or withdrawn before it went
  try {
    await postOrUpdate("APPROVAL", chat.id, { approvalId }, approvalCard(view));
  } catch (err) {
    if (err instanceof TeamsOffError) return; // turned off since
    throw err;
  }
}

/** Every approval card of the ticket's approvals, redrawn for the person whose chat it's in. */
export async function updateApprovalCards(ticketId: string): Promise<void> {
  const cards = await db.teamsCard.findMany({
    where: { kind: "APPROVAL", approval: { ticketId }, activityId: { not: "" } },
    include: { conversation: { select: { userId: true } } },
  });
  let failure: unknown;
  for (const c of cards) {
    const userId = c.conversation.userId;
    if (!userId || !c.approvalId) continue;
    try {
      const view = await approvalCardView(c.approvalId, userId);
      await updatePostedCard(c, view ? approvalCard(view) : goneCard());
    } catch (err) {
      if (err instanceof TeamsOffError) return;
      failure ??= err;
    }
  }
  if (failure) {
    logger.warn({ err: (failure as Error).message }, "Teams: an approval card couldn't be updated");
    throw failure;
  }
}
