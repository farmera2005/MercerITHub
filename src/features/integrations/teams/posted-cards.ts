import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { TeamsCardKind } from "@/generated/prisma/enums";
import { db } from "@/server/db";
import { cardActivity, type AdaptiveCardJson } from "./cards";
import { deliver, targetOf } from "./send";

/**
 * Cards IT Hub posts once and then updates in place (PLAN.md §13.2 "Cards"): approval cards and
 * the channel posts, recorded in `teams_cards` (delivery bookkeeping, not audited, like the
 * requester's ticket card). A row is claimed before the card is posted, its message ID still
 * empty, so two jobs at once can't post the same card twice.
 */

/** A claim older than this is a send that never finished (the worker stopped): it's taken over. */
const STALE_CLAIM_MS = 5 * 60_000;

type Subject = { ticketId: string } | { approvalId: string };
export type PostResult = "posted" | "updated" | "gone" | "busy";

/** Replaces a posted card. False when its message (or the conversation) is gone: the row is forgotten. */
export async function updatePostedCard(
  row: { id: string; conversationId: string; activityId: string },
  card: AdaptiveCardJson,
): Promise<boolean> {
  if (!row.activityId) return false; // still being posted
  const target = await targetOf(row.conversationId);
  if (!target) return false;
  const id = await deliver(target, cardActivity(card), { updateId: row.activityId });
  if (id === null) {
    await db.teamsCard.deleteMany({ where: { id: row.id } });
    return false;
  }
  return true;
}

/** Posts the card to the conversation, or updates it there if it was posted before. */
export async function postOrUpdate(
  kind: TeamsCardKind,
  conversationId: string,
  subject: Subject,
  card: AdaptiveCardJson,
  now = Date.now(),
): Promise<PostResult> {
  const where = { conversationId, kind, ...subject };
  const existing = await db.teamsCard.findFirst({ where });
  if (existing?.activityId) return (await updatePostedCard(existing, card)) ? "updated" : "gone";
  if (existing) {
    if (now - existing.updatedAt.getTime() < STALE_CLAIM_MS) return "busy";
    await db.teamsCard.deleteMany({ where: { id: existing.id, activityId: "" } });
  }
  let claimId: string;
  try {
    claimId = (await db.teamsCard.create({ data: { ...where, activityId: "" }, select: { id: true } })).id;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return "busy";
    throw err;
  }
  try {
    const target = await targetOf(conversationId);
    const id = target ? await deliver(target, cardActivity(card)) : null;
    if (!id) {
      await db.teamsCard.deleteMany({ where: { id: claimId } });
      return "gone";
    }
    await db.teamsCard.update({ where: { id: claimId }, data: { activityId: id } });
    return "posted";
  } catch (err) {
    await db.teamsCard.deleteMany({ where: { id: claimId } });
    throw err;
  }
}
