import "server-only";
import { DONE, FINAL, STATUS_LABELS, ticketKey } from "@/features/tickets/state-machines";
import { db } from "@/server/db";
import { itChannelCard, majorIncidentCard, type IncidentPostView } from "./cards";
import { postOrUpdate, updatePostedCard } from "./posted-cards";
import { loadTeamsSettings } from "./settings";
import { CHANNEL_PRIORITIES } from "./ticket-hooks";
import { browserUrl } from "./ticket-view";

/**
 * The channel posts (PLAN.md §13.1 F): a card in the IT channel for each P1/P2 incident (new, or
 * raised to P1/P2), and the major-incident broadcast in the announcements channel (posted when the
 * flag is set, updated when it's cleared or the incident is resolved). Both are updated as the
 * incident moves; the channels are picked in Admin → Teams.
 */

async function postView(ticketId: string): Promise<(IncidentPostView & { type: string; deleted: boolean }) | null> {
  const t = await db.ticket.findUnique({
    where: { id: ticketId },
    include: {
      assignee: { select: { name: true } },
      assignmentGroup: { select: { name: true } },
      site: { select: { name: true } },
      service: { select: { name: true } },
    },
  });
  if (!t) return null;
  const key = ticketKey(t);
  const done = DONE.includes(t.status) || FINAL.includes(t.status);
  return {
    type: t.type,
    deleted: !!t.deletedAt,
    key,
    title: t.title,
    priority: t.priority ?? "",
    statusLabel: STATUS_LABELS[t.status],
    done,
    major: t.isMajorIncident,
    withIt: t.assignee?.name ?? t.assignmentGroup?.name ?? undefined,
    site: t.site?.name,
    service: t.service?.name,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    resolution: t.resolutionNotes ?? undefined,
    gone: !!t.deletedAt,
    url: await browserUrl(`/tickets/${key}`),
  };
}

/** The saved conversation for a channel picked in Admin → Teams, if the app is still in its team. */
async function channelConversation(channelKey: string): Promise<string | null> {
  if (!channelKey) return null;
  return (await db.teamsConversationRef.findUnique({ where: { channelKey }, select: { id: true } }))?.id ?? null;
}

/** Worker (part of `teams:ticketCard`): posts or updates the incident's channel cards. */
export async function updateChannelPosts(ticketId: string): Promise<void> {
  const v = await postView(ticketId);
  if (!v || v.type !== "INCIDENT") return;
  const posted = await db.teamsCard.findMany({
    where: { ticketId, kind: { in: ["IT_CHANNEL", "MAJOR_INCIDENT"] } },
  });
  const helpUrl = await browserUrl("/portal");
  const draw = (kind: "IT_CHANNEL" | "MAJOR_INCIDENT") =>
    kind === "IT_CHANNEL" ? itChannelCard(v) : majorIncidentCard({ ...v, helpUrl });

  // Posted before: updated where they are, whichever channel is picked now.
  for (const row of posted) await updatePostedCard(row, draw(row.kind as "IT_CHANNEL" | "MAJOR_INCIDENT"));

  if (v.deleted || v.done) return;
  const s = await loadTeamsSettings();
  const wants: Array<["IT_CHANNEL" | "MAJOR_INCIDENT", string]> = [];
  if ((CHANNEL_PRIORITIES as readonly string[]).includes(v.priority)) wants.push(["IT_CHANNEL", s.itChannel]);
  if (v.major) wants.push(["MAJOR_INCIDENT", s.announcementsChannel]);
  for (const [kind, channelKey] of wants) {
    if (posted.some((p) => p.kind === kind)) continue;
    const conversationId = await channelConversation(channelKey);
    if (conversationId) await postOrUpdate(kind, conversationId, { ticketId }, draw(kind));
  }
}
