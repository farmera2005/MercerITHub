import "server-only";
import { z } from "zod";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { ConflictError, NotFoundError } from "@/server/errors";
import { afterCommit, mutate } from "@/server/mutate";
import { enqueue } from "@/server/queue";
import { withAd } from "@/features/integrations/ad/client";
import { adConfigured, loadAdSettings } from "@/features/integrations/ad/settings";
import { createGraphClient, graphConfigured, type GraphGroup } from "@/features/integrations/entra/graph";

export const RegisterGroupInput = z.object({
  entraObjectId: z.uuid("Enter the group's Object ID (a GUID) from Entra ID."),
  name: z.string().trim().max(200).optional(),
  isAssignmentGroup: z.boolean().default(false),
});

export const SetGroupActiveInput = z.object({ groupId: z.uuid(), isActive: z.boolean() });

export const RegisterAdGroupInput = z.object({
  adObjectGuid: z.uuid(),
  isAssignmentGroup: z.boolean().default(false),
});

export async function listGroups() {
  return db.group.findMany({
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    include: { _count: { select: { members: true } } },
  });
}

export async function getGroup(id: string) {
  const group = await db.group.findUnique({
    where: { id },
    include: {
      members: {
        include: { user: { select: { id: true, name: true, email: true, isActive: true } } },
        orderBy: { user: { name: "asc" } },
      },
      _count: { select: { permissionOverrides: true } },
    },
  });
  if (!group) throw new NotFoundError("Group not found.");
  return group;
}

/** Searches Entra groups by name (needs Graph). Returns [] when Graph isn't configured. */
export async function searchEntraGroups(query: string): Promise<GraphGroup[]> {
  if (!(await graphConfigured()) || query.trim().length < 2) return [];
  return (await createGraphClient()).searchGroups(query.trim());
}

/**
 * Registers an Entra security group so it can be used in docs permission overrides
 * (decision 6). Membership is filled by the directory sync, queued right after.
 */
export async function registerGroup(actor: Actor, input: z.output<typeof RegisterGroupInput>) {
  const oid = input.entraObjectId.toLowerCase();
  let name = input.name?.trim();
  let description: string | undefined;
  if (await graphConfigured()) {
    const g = await (await createGraphClient()).getGroup(oid);
    if (!g) throw new NotFoundError("No group with that Object ID in Entra ID.");
    name = g.displayName;
    description = g.description ?? undefined;
  }
  if (!name) throw new ConflictError("Enter a name: Graph isn't configured, so it can't be looked up.");
  return mutate(actor, async (tx) => {
    if (await tx.group.findUnique({ where: { entraObjectId: oid } }))
      throw new ConflictError("That group is already registered.");
    const group = await tx.group.create({
      data: { name, description, source: "ENTRA", entraObjectId: oid, isAssignmentGroup: input.isAssignmentGroup },
    });
    await audit(tx, { action: "group.register", entityType: "group", entityId: group.id, after: group });
    afterCommit(() => enqueue("sync", "entraUsers", {}));
    return group;
  });
}

/**
 * Registers an AD group (decision 34): for docs permission overrides and as a ticket team. Its
 * members (nested groups included) come from the AD sync, queued right after.
 */
export async function registerAdGroup(actor: Actor, input: z.output<typeof RegisterAdGroupInput>) {
  const s = await loadAdSettings();
  if (!adConfigured(s)) throw new ConflictError("Set up Active Directory first (Admin → Active Directory).");
  const guid = input.adObjectGuid.toLowerCase();
  const g = await withAd(s, (ad) => ad.getGroup(guid));
  if (!g) throw new NotFoundError("That group isn't in Active Directory any more.");
  return mutate(actor, async (tx) => {
    if (await tx.group.findUnique({ where: { adObjectGuid: guid } }))
      throw new ConflictError("That group is already registered.");
    const group = await tx.group.create({
      data: {
        name: g.name,
        description: g.description,
        email: g.email,
        source: "AD",
        adObjectGuid: guid,
        isAssignmentGroup: input.isAssignmentGroup,
      },
    });
    await audit(tx, { action: "group.register", entityType: "group", entityId: group.id, after: group });
    afterCommit(() => enqueue("sync", "entraUsers", {}));
    return group;
  });
}

export async function setGroupActive(actor: Actor, input: z.output<typeof SetGroupActiveInput>) {
  return mutate(actor, async (tx) => {
    const before = await tx.group.findUnique({ where: { id: input.groupId } });
    if (!before) throw new NotFoundError("Group not found.");
    const group = await tx.group.update({ where: { id: input.groupId }, data: { isActive: input.isActive } });
    await audit(tx, {
      action: input.isActive ? "group.activate" : "group.deactivate",
      entityType: "group",
      entityId: group.id,
      before: { isActive: before.isActive },
      after: { isActive: group.isActive },
    });
    return group;
  });
}

/** Queues a directory sync now (Admin → Groups → "Sync now"). */
export async function requestDirectorySync(actor: Actor) {
  await mutate(actor, async (tx) => {
    await audit(tx, { action: "entra.sync.requested", entityType: "system" });
    afterCommit(() => enqueue("sync", "entraUsers", {}));
  });
  return { graphConfigured: await graphConfigured() };
}
