import "server-only";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { mutate, unchanged } from "@/server/mutate";

/**
 * Who a Teams activity is from (PLAN.md §13.2 "People"): matched on the Entra object ID Teams
 * sends, else by email or UPN from the bot's member lookup (decision 34 a). Someone IT Hub doesn't
 * know yet is added as a requester, as Microsoft sign-in would; other tenants and guests are
 * refused (decision 2a), as are disabled accounts.
 */

/** What Teams' member lookup says about the person (`TeamsChannelAccount`). */
export interface TeamsMember {
  name?: string;
  email?: string;
  userPrincipalName?: string;
  /** "user", "guest", "anonymous"… */
  userRole?: string;
}

export interface TeamsSender {
  /** Teams' tenant for the activity (conversation.tenantId or channelData.tenant.id). */
  tenantId?: string;
  /** The person's Entra object ID (`from.aadObjectId`). */
  aadObjectId?: string;
  name?: string;
}

export type TeamsPerson =
  | { ok: true; userId: string; name: string; created: boolean }
  | { ok: false; reason: "other-tenant" | "guest" | "unknown" | "inactive" };

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveTeamsPerson(
  sender: TeamsSender,
  tenantId: string | undefined,
  lookup: () => Promise<TeamsMember | null>,
): Promise<TeamsPerson> {
  if (!tenantId || sender.tenantId?.toLowerCase() !== tenantId.toLowerCase())
    return { ok: false, reason: "other-tenant" };
  const oid = sender.aadObjectId && GUID.test(sender.aadObjectId) ? sender.aadObjectId.toLowerCase() : undefined;
  if (oid) {
    const known = await db.user.findFirst({
      where: { entraObjectId: oid },
      select: { id: true, name: true, isActive: true },
    });
    if (known)
      return known.isActive
        ? { ok: true, userId: known.id, name: known.name, created: false }
        : { ok: false, reason: "inactive" };
  }

  const member = await lookup().catch(() => null);
  if (member?.userRole?.toLowerCase() === "guest" || member?.userRole?.toLowerCase() === "anonymous")
    return { ok: false, reason: "guest" };
  const ids = [member?.email, member?.userPrincipalName]
    .filter((x): x is string => !!x && x.includes("@"))
    .map((x) => x.toLowerCase());
  if (!oid || !ids.length) return { ok: false, reason: "unknown" };
  // A UPN with #EXT# is a guest's, whatever the role says.
  if (ids.some((x) => x.includes("#ext#"))) return { ok: false, reason: "guest" };

  return mutate(systemActor(), async (tx) => {
    const byEmail = await tx.user.findFirst({
      where: { kind: "ENTRA", OR: ids.map((email) => ({ email: { equals: email, mode: "insensitive" as const } })) },
      select: { id: true, name: true, isActive: true, entraObjectId: true },
    });
    if (byEmail) {
      if (!byEmail.isActive) {
        unchanged();
        return { ok: false, reason: "inactive" } as const;
      }
      if (!byEmail.entraObjectId) {
        await tx.user.update({ where: { id: byEmail.id }, data: { entraObjectId: oid } });
        await audit(tx, {
          action: "user.update",
          entityType: "user",
          entityId: byEmail.id,
          summary: `Linked ${byEmail.name}'s Microsoft account (seen in Teams)`,
          after: { entraObjectId: oid },
        });
      } else unchanged();
      return { ok: true, userId: byEmail.id, name: byEmail.name, created: false } as const;
    }
    const name = (member?.name || sender.name || ids[0]!).slice(0, 200);
    const u = await tx.user.create({
      data: { kind: "ENTRA", email: ids[0]!, name, entraObjectId: oid, emailVerified: true },
      select: { id: true },
    });
    await audit(tx, {
      action: "user.create",
      entityType: "user",
      entityId: u.id,
      summary: `Added ${name} from Teams (first used IT Hub's Teams app)`,
    });
    return { ok: true, userId: u.id, name, created: true } as const;
  });
}

/** Notes that the person has used the bot or the tab: Teams notifications on by default (proposal F). */
export async function noteTeamsUse(userId: string): Promise<void> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { teamsUsedAt: true } });
  if (!u || u.teamsUsedAt) return;
  await mutate(systemActor(), async (tx) => {
    const { count } = await tx.user.updateMany({
      where: { id: userId, teamsUsedAt: null },
      data: { teamsUsedAt: new Date() },
    });
    if (!count) return unchanged();
    await audit(tx, {
      action: "user.update",
      entityType: "user",
      entityId: userId,
      summary: "First used IT Hub in Teams: Teams notifications are on by default",
    });
  });
}
