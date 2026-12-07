import "server-only";
import { isNotificationEvent, NOTIFICATION_EVENTS } from "@/features/tickets/notifications/events";
import { ticketKey } from "@/features/tickets/state-machines";
import { db } from "@/server/db";
import type { TeamsNotification } from "./ticket-hooks";
import { cardActivity, notificationCard } from "./cards";
import { tabDeepLink } from "./links";
import { deliver, targetOf, TeamsOffError } from "./send";
import { loadTeamsSettings } from "./settings";
import { browserUrl } from "./ticket-view";

/**
 * notify()'s Teams channel (PLAN.md §13.1 F), in the worker (`teams:notify`): a short card in the
 * person's chat with the bot, with the ticket and two links: open it in the tab (a Teams deep
 * link, for the requester's own tickets) or in the browser.
 */
export async function sendTeamsNotification(n: TeamsNotification): Promise<void> {
  const [user, chat] = await Promise.all([
    db.user.findUnique({ where: { id: n.userId }, select: { isActive: true } }),
    db.teamsConversationRef.findFirst({ where: { userId: n.userId }, select: { id: true } }),
  ]);
  if (!user?.isActive || !chat) return;
  const target = await targetOf(chat.id);
  if (!target) return;
  const s = await loadTeamsSettings();
  const links: Array<{ title: string; url: string }> = [];
  // The tab shows a requester's own tickets: their events link there; IT's go to the browser.
  const forRequester = isNotificationEvent(n.event) && NOTIFICATION_EVENTS[n.event].audience === "requester";
  if (n.ticketId && forRequester && s.botAppId) {
    const t = await db.ticket.findUnique({ where: { id: n.ticketId }, select: { type: true, number: true } });
    if (t) links.push({ title: "Open in Teams", url: tabDeepLink(s.botAppId, ticketKey(t)) });
  }
  if (n.link) links.push({ title: "Open in browser", url: await browserUrl(n.link) });
  try {
    await deliver(target, cardActivity(notificationCard({ title: n.title, body: n.body, links })));
  } catch (err) {
    if (err instanceof TeamsOffError) return; // turned off since
    throw err;
  }
}
