import "server-only";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "./actor";
import { db } from "./db";

/** Builds the Actor for a user id; null if the user is missing or deactivated. */
export async function loadActor(userId: string): Promise<Actor | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      kind: true,
      roles: true,
      isActive: true,
      groupMembers: { where: { group: { isActive: true } }, select: { groupId: true } },
    },
  });
  if (!user || !user.isActive) return null;
  const roles: Role[] = ["REQUESTER", ...user.roles.filter((r) => r !== "REQUESTER")];
  const groupIds = user.groupMembers.map((g) => g.groupId);
  return {
    kind: user.kind === "SYSTEM" ? "system" : "user",
    userId: user.id,
    displayName: user.name,
    roles,
    groupIds,
    principalKeys: principalKeysFor(roles, groupIds),
    isBreakGlass: user.kind === "BREAK_GLASS",
  };
}
