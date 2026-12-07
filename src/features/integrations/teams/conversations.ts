import "server-only";
import { z } from "zod";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { mutate, unchanged } from "@/server/mutate";

/**
 * Where IT Hub can reach people and teams in Teams (PLAN.md §13.2 "Conversation references"): one
 * row per person's chat with the bot, and one per channel of each team the app is in. Saved when
 * the app is installed and when someone messages the bot; removed when it's uninstalled.
 */

export const PersonalRef = z.object({
  serviceUrl: z.string(),
  conversationId: z.string(),
  tenantId: z.string(),
  /** The person's Teams ID ("29:…"), for the member lookup. */
  teamsUserId: z.string(),
});
export type PersonalRef = z.infer<typeof PersonalRef>;

export const ChannelRef = z.object({
  serviceUrl: z.string(),
  conversationId: z.string(),
  tenantId: z.string(),
  teamId: z.string(),
  teamName: z.string(),
  channelName: z.string(),
});
export type ChannelRef = z.infer<typeof ChannelRef>;

const same = (a: unknown, b: unknown) =>
  Object.entries(a as Record<string, unknown>).every(([k, v]) => (b as Record<string, unknown>)[k] === v) &&
  Object.keys(a as object).length === Object.keys(b as object).length;

/** The person's chat with the bot: saved, or refreshed if Teams moved it (a new service address). */
export async function savePersonalRef(userId: string, ref: PersonalRef): Promise<"added" | "updated" | "same"> {
  return mutate(systemActor(), async (tx) => {
    const row = await tx.teamsConversationRef.findFirst({ where: { userId } });
    if (row && same(row.reference, ref) && row.conversationId === ref.conversationId) {
      unchanged();
      return "same" as const;
    }
    if (row) {
      await tx.teamsConversationRef.update({
        where: { id: row.id },
        data: { conversationId: ref.conversationId, reference: ref, lastUsedAt: new Date() },
      });
    } else {
      await tx.teamsConversationRef.create({
        data: { userId, conversationId: ref.conversationId, reference: ref, lastUsedAt: new Date() },
      });
    }
    await audit(tx, {
      action: row ? "teams.conversation.update" : "teams.conversation.add",
      entityType: "user",
      entityId: userId,
      summary: row ? "Teams chat with the bot moved" : "IT Hub's Teams app installed: the bot can message them",
    });
    return row ? ("updated" as const) : ("added" as const);
  });
}

/** The app was uninstalled for the person: the bot can't message them any more. */
export async function removePersonalRef(userId: string): Promise<void> {
  await mutate(systemActor(), async (tx) => {
    const { count } = await tx.teamsConversationRef.deleteMany({ where: { userId } });
    if (!count) return unchanged();
    await audit(tx, {
      action: "teams.conversation.remove",
      entityType: "user",
      entityId: userId,
      summary: "IT Hub's Teams app uninstalled",
    });
  });
}

/** A team's channels, as Teams lists them now: added, renamed or removed to match. */
export async function saveTeamChannels(
  team: { teamId: string; teamName: string; serviceUrl: string; tenantId: string },
  channels: Array<{ id: string; name?: string | null }>,
): Promise<{ added: number; updated: number; removed: number }> {
  return mutate(systemActor(), async (tx) => {
    const rows = await tx.teamsConversationRef.findMany({
      where: { channelKey: { not: null }, reference: { path: ["teamId"], equals: team.teamId } },
    });
    let added = 0;
    let updated = 0;
    for (const c of channels) {
      const ref: ChannelRef = {
        ...team,
        conversationId: c.id,
        channelName: c.name?.trim() || "General",
      };
      const row = rows.find((r) => r.channelKey === c.id);
      if (row && same(row.reference, ref)) continue;
      if (row) {
        await tx.teamsConversationRef.update({ where: { id: row.id }, data: { reference: ref, conversationId: c.id } });
        updated++;
      } else {
        // A channel moved between teams keeps its key: take it over.
        await tx.teamsConversationRef.upsert({
          where: { channelKey: c.id },
          create: { channelKey: c.id, conversationId: c.id, reference: ref },
          update: { reference: ref, conversationId: c.id },
        });
        added++;
      }
    }
    const gone = rows.filter((r) => !channels.some((c) => c.id === r.channelKey)).map((r) => r.id);
    if (gone.length) await tx.teamsConversationRef.deleteMany({ where: { id: { in: gone } } });
    if (!added && !updated && !gone.length) {
      unchanged();
      return { added, updated, removed: 0 };
    }
    await audit(tx, {
      action: rows.length ? "teams.team.update" : "teams.team.add",
      entityType: "teams_team",
      entityId: team.teamId.slice(0, 200),
      summary: rows.length
        ? `Teams: ${team.teamName}'s channels updated`
        : `IT Hub's Teams app added to the team ${team.teamName}`,
      after: { channels: channels.map((c) => c.name?.trim() || "General") },
    });
    return { added, updated, removed: gone.length };
  });
}

/** The app was removed from a team: its channels go (and a channel setting pointing there stops working). */
export async function removeTeam(teamId: string): Promise<void> {
  await mutate(systemActor(), async (tx) => {
    const { count } = await tx.teamsConversationRef.deleteMany({
      where: { channelKey: { not: null }, reference: { path: ["teamId"], equals: teamId } },
    });
    if (!count) return unchanged();
    await audit(tx, {
      action: "teams.team.remove",
      entityType: "teams_team",
      entityId: teamId.slice(0, 200),
      summary: "IT Hub's Teams app removed from a team",
    });
  });
}

/** The channels IT Hub can post to, for Admin → Teams' pickers. */
export async function listChannels(): Promise<Array<{ key: string; team: string; channel: string }>> {
  const rows = await db.teamsConversationRef.findMany({ where: { channelKey: { not: null } } });
  return rows
    .map((r) => {
      const ref = ChannelRef.safeParse(r.reference);
      return ref.success ? { key: r.channelKey!, team: ref.data.teamName, channel: ref.data.channelName } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort(
      (a, b) =>
        a.team.localeCompare(b.team) ||
        Number(b.channel === "General") - Number(a.channel === "General") ||
        a.channel.localeCompare(b.channel),
    );
}
