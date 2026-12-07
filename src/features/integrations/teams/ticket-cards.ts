import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { ticketKey } from "@/features/tickets/state-machines";
import { rolesWith } from "@/server/authz";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { updateApprovalCards } from "./approval-cards";
import { cardActivity, noticeCard, plain, ticketCard } from "./cards";
import { updateChannelPosts } from "./channel-posts";
import { deliver, targetOf, TeamsOffError } from "./send";
import { ticketCardView } from "./ticket-view";

/**
 * Each ticket has one card in a person's chat with the bot (PLAN.md §13.1 D), recorded in
 * `teams_cards` so the worker can update it in place. The rows are delivery bookkeeping (which
 * Teams message shows which ticket), written directly like email delivery status, not audited.
 */

/** A card that's no longer the ticket's live card turns into this. */
export function movedCard(key: string, title: string) {
  return noticeCard([`${key}: ${plain(title)}`, "This ticket's latest card is further down this chat."]);
}

async function chatOf(userId: string): Promise<string | null> {
  return (await db.teamsConversationRef.findFirst({ where: { userId }, select: { id: true } }))?.id ?? null;
}

/**
 * Message `activityId` in the person's chat now shows `ticketId`. Returns the message that showed
 * it before (to turn into a "moved" notice), if any.
 */
export async function trackTicketCard(
  userId: string,
  ticketId: string,
  activityId: string,
): Promise<{ activityId: string } | null> {
  const conversationId = await chatOf(userId);
  if (!conversationId) return null;
  // A message shows one ticket: a reply to a closed ticket turns its card into the new ticket's.
  await db.teamsCard.deleteMany({ where: { conversationId, activityId, NOT: { ticketId } } });
  const existing = await db.teamsCard.findFirst({ where: { conversationId, kind: "TICKET", ticketId } });
  if (existing) {
    if (existing.activityId === activityId) return null;
    await db.teamsCard.update({ where: { id: existing.id }, data: { activityId } });
    return { activityId: existing.activityId };
  }
  try {
    await db.teamsCard.create({ data: { kind: "TICKET", conversationId, ticketId, activityId } });
  } catch (err) {
    // Two clicks at once: the other one made the row.
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    await db.teamsCard.updateMany({ where: { conversationId, kind: "TICKET", ticketId }, data: { activityId } });
  }
  return null;
}

/** The ticket a message in the person's chat shows, if it's one of the bot's ticket cards. */
export async function ticketOfCard(userId: string, activityId: string): Promise<string | null> {
  const row = await db.teamsCard.findFirst({
    where: { activityId, kind: "TICKET", conversation: { userId } },
    select: { ticketId: true },
  });
  return row?.ticketId ?? null;
}

/**
 * Worker (`teams:ticketCard`): every card the ticket has, redrawn for the person whose chat it's
 * in, then its approval cards and channel posts (posted when it becomes a P1/P2 or major incident).
 */
export async function updateTicketCards(ticketId: string): Promise<void> {
  let failure: unknown;
  for (const step of [updateRequesterCards, updateApprovalCards, updateChannelPosts]) {
    try {
      await step(ticketId);
    } catch (err) {
      if (err instanceof TeamsOffError) return; // turned off since the change: nothing to update
      failure ??= err;
    }
  }
  if (failure) throw failure;
}

/** The requester's (and anyone else's) ticket card in their chat with the bot. */
async function updateRequesterCards(ticketId: string): Promise<void> {
  const cards = await db.teamsCard.findMany({
    where: { ticketId, kind: "TICKET" },
    include: { conversation: { select: { userId: true } } },
  });
  let failure: unknown;
  for (const c of cards) {
    const userId = c.conversation.userId;
    if (!userId) continue;
    try {
      const target = await targetOf(c.conversationId);
      if (!target) continue;
      const view = await ticketCardView(ticketId, userId);
      const id = await deliver(target, cardActivity(ticketCard(view)), { updateId: c.activityId });
      if (id === null) await db.teamsCard.deleteMany({ where: { id: c.id } }); // they deleted the message
    } catch (err) {
      if (err instanceof TeamsOffError) return; // turned off since the change: nothing to update
      failure ??= err;
    }
  }
  if (failure) throw failure;
}

const MAX_REPLY = 2000;

/** Worker (`teams:ticketReply`): IT's public reply, as a message in each chat with the ticket's card. */
export async function sendItReply(commentId: string): Promise<void> {
  const c = await db.ticketComment.findUnique({
    where: { id: commentId },
    select: {
      ticketId: true,
      visibility: true,
      isSystem: true,
      bodyText: true,
      authorId: true,
      author: { select: { name: true, roles: true } },
      ticket: { select: { type: true, number: true, title: true, deletedAt: true } },
    },
  });
  if (!c || c.visibility !== "PUBLIC" || c.isSystem || c.ticket.deletedAt || !c.author) return;
  if (!c.author.roles.some((r) => rolesWith("tickets.work").includes(r))) return;
  const cards = await db.teamsCard.findMany({
    where: { ticketId: c.ticketId, kind: "TICKET", conversation: { userId: { not: c.authorId } } },
    include: { conversation: { select: { userId: true } } },
  });
  const key = ticketKey(c.ticket);
  const body = c.bodyText.length > MAX_REPLY ? `${c.bodyText.slice(0, MAX_REPLY - 1).trimEnd()}…` : c.bodyText;
  const text = `${c.author.name} in IT replied on ${key} (${c.ticket.title}):\n\n${body.trim() || "(a file)"}`;
  let failure: unknown;
  let sent = 0;
  for (const card of cards) {
    const userId = card.conversation.userId;
    if (!userId) continue;
    try {
      // Only people who can still see the ticket (a CC can be removed, an account turned off).
      const view = await ticketCardView(c.ticketId, userId);
      if (view.gone) continue;
      const target = await targetOf(card.conversationId);
      if (target && (await deliver(target, { type: "message", textFormat: "plain", text }))) sent++;
    } catch (err) {
      if (err instanceof TeamsOffError) return; // turned off since the reply
      failure ??= err;
    }
  }
  if (!failure) return;
  // Retried only when nobody got it, so nobody gets it twice; the card shows the reply either way.
  if (!sent) throw failure;
  logger.warn({ err: (failure as Error).message }, "Teams: IT's reply didn't reach every chat");
}
