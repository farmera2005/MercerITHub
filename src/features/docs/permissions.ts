import "server-only";
import { z } from "zod";
import type { EntityType, Role } from "@/generated/prisma/enums";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan, assertCanOn, type DocRef } from "@/server/authz";
import { recomputeResolvedPermissions } from "@/server/authz/resolved-permissions";
import { db, type Tx } from "@/server/db";
import { BadRequestError, NotFoundError } from "@/server/errors";
import { mutate } from "@/server/mutate";

export const ROLES: Role[] = ["REQUESTER", "AGENT", "APPROVER", "KNOWLEDGE_MANAGER", "ADMIN"];

const PermFlags = z.object({
  view: z.boolean(),
  create: z.boolean(),
  update: z.boolean(),
  delete: z.boolean(),
});

export const Grant = z.discriminatedUnion("principalType", [
  PermFlags.extend({ principalType: z.literal("ROLE"), role: z.enum(ROLES as [Role, ...Role[]]) }),
  PermFlags.extend({ principalType: z.literal("GROUP"), groupId: z.uuid() }),
]);
export type Grant = z.infer<typeof Grant>;

export const EntityRef = z.object({
  type: z.enum(["SHELF", "BOOK", "CHAPTER", "PAGE"]),
  id: z.uuid(),
});

export const SetOverridesInput = z.object({
  entity: EntityRef,
  /** null = remove all overrides (inherit again). */
  grants: z.array(Grant).max(100).nullable(),
});

/** Admins always keep full access to restricted items, so nothing can become unmanageable (decision 20). */
const ADMIN_GRANT: Grant = {
  principalType: "ROLE",
  role: "ADMIN",
  view: true,
  create: true,
  update: true,
  delete: true,
};

const FK: Record<EntityType, "shelfId" | "bookId" | "chapterId" | "pageId"> = {
  SHELF: "shelfId",
  BOOK: "bookId",
  CHAPTER: "chapterId",
  PAGE: "pageId",
};

async function assertEntityExists(client: Tx | typeof db, ref: DocRef): Promise<{ name: string }> {
  const where = { id: ref.id, deletedAt: null };
  const row =
    ref.type === "SHELF"
      ? await client.shelf.findFirst({ where, select: { name: true } })
      : ref.type === "BOOK"
        ? await client.book.findFirst({ where, select: { name: true } })
        : ref.type === "CHAPTER"
          ? await client.chapter.findFirst({ where, select: { name: true } })
          : await client.page.findFirst({ where, select: { title: true } }).then((p) => (p ? { name: p.title } : null));
  if (!row) throw new NotFoundError();
  return row;
}

function normaliseGrants(grants: Grant[]): Grant[] {
  const byKey = new Map<string, Grant>();
  for (const g of grants) {
    // Any other right implies view.
    const fixed = { ...g, view: g.view || g.create || g.update || g.delete };
    byKey.set(g.principalType === "ROLE" ? `role:${g.role}` : `group:${g.groupId}`, fixed);
  }
  byKey.set("role:ADMIN", ADMIN_GRANT);
  return [...byKey.values()].filter((g) => g.view);
}

/** Sets (or clears) the overrides on one shelf/book/chapter/page, recomputes, audits. */
export async function setOverrides(actor: Actor, input: z.output<typeof SetOverridesInput>) {
  assertCan(actor, "docs.managePermissions");
  const ref = input.entity as DocRef;
  return mutate(actor, async (tx) => {
    await assertCanOn(actor, "view", ref, tx);
    const entity = await assertEntityExists(tx, ref);
    const fk = FK[ref.type];
    const before = await tx.permissionOverride.findMany({ where: { [fk]: ref.id } });
    const grants = input.grants === null ? null : normaliseGrants(input.grants);
    if (grants) {
      const groupIds = grants.filter((g) => g.principalType === "GROUP").map((g) => (g as { groupId: string }).groupId);
      const found = await tx.group.count({ where: { id: { in: groupIds }, isActive: true } });
      if (found !== new Set(groupIds).size) throw new BadRequestError("Unknown or inactive group.");
    }
    await tx.permissionOverride.deleteMany({ where: { [fk]: ref.id } });
    if (grants) {
      await tx.permissionOverride.createMany({
        data: grants.map((g) => ({
          entityType: ref.type,
          [fk]: ref.id,
          principalType: g.principalType,
          role: g.principalType === "ROLE" ? g.role : null,
          groupId: g.principalType === "GROUP" ? g.groupId : null,
          canView: g.view,
          canCreate: g.create,
          canUpdate: g.update,
          canDelete: g.delete,
        })),
      });
    }
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: grants ? "permission.override.set" : "permission.override.clear",
      entityType: ref.type.toLowerCase(),
      entityId: ref.id,
      summary: `${grants ? "Set" : "Cleared"} permissions on ${ref.type.toLowerCase()} "${entity.name}"`,
      before: before.map(summariseOverride),
      after: grants ?? [],
    });
    return { grants };
  });
}

function summariseOverride(o: {
  principalType: string;
  role: Role | null;
  groupId: string | null;
  canView: boolean;
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
}) {
  return {
    principal: o.principalType === "ROLE" ? `role:${o.role}` : `group:${o.groupId}`,
    view: o.canView,
    create: o.canCreate,
    update: o.canUpdate,
    delete: o.canDelete,
  };
}

/** Everything the Permissions tab shows: the overrides, where inheritance comes from, and who can see it. */
export async function getPermissionsView(actor: Actor, ref: DocRef) {
  assertCan(actor, "docs.managePermissions");
  await assertCanOn(actor, "view", ref);
  await assertEntityExists(db, ref);
  const fk = FK[ref.type];
  const [overrides, resolved, groups] = await Promise.all([
    db.permissionOverride.findMany({ where: { [fk]: ref.id }, include: { group: { select: { name: true } } } }),
    db.resolvedPermission.findMany({ where: { entityType: ref.type, entityId: ref.id } }),
    db.group.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  return {
    hasOverrides: overrides.length > 0,
    overrides: overrides.map((o) => ({
      ...summariseOverride(o),
      label: o.principalType === "ROLE" ? o.role! : (o.group?.name ?? "Unknown group"),
    })),
    inheritsFrom: overrides.length > 0 ? null : await describeInheritance(ref),
    effective: resolved
      .map((r) => ({
        principal: r.principalKey,
        label: r.principalKey.startsWith("role:")
          ? r.principalKey.slice(5)
          : (groupName.get(r.principalKey.slice(6)) ?? "Unknown group"),
        view: r.canView,
        create: r.canCreate,
        update: r.canUpdate,
        delete: r.canDelete,
      }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    availableGroups: groups,
  };
}

async function describeInheritance(ref: DocRef): Promise<string> {
  if (ref.type === "SHELF") return "Role defaults (Admin → Role defaults)";
  if (ref.type === "BOOK") {
    const shelves = await db.shelfBook.findMany({
      where: { bookId: ref.id, shelf: { deletedAt: null } },
      include: { shelf: { select: { name: true } } },
    });
    return shelves.length
      ? `Its shelves: ${shelves.map((s) => s.shelf.name).join(", ")} (visible through any of them)`
      : "Role defaults (the book isn't on a shelf)";
  }
  if (ref.type === "CHAPTER") {
    const c = await db.chapter.findUnique({ where: { id: ref.id }, select: { book: { select: { name: true } } } });
    return `Its book: ${c?.book.name ?? "?"}`;
  }
  const p = await db.page.findUnique({
    where: { id: ref.id },
    select: { chapter: { select: { name: true } }, book: { select: { name: true } } },
  });
  return p?.chapter ? `Its chapter: ${p.chapter.name}` : `Its book: ${p?.book.name ?? "?"}`;
}

// ── Global role defaults (Admin → Role defaults)

export const SetRoleDefaultInput = PermFlags.extend({ role: z.enum(ROLES as [Role, ...Role[]]) });

export async function getRoleDefaults() {
  const rows = await db.roleDocPermission.findMany();
  return ROLES.map((role) => {
    const r = rows.find((x) => x.role === role);
    return { role, view: !!r?.canView, create: !!r?.canCreate, update: !!r?.canUpdate, delete: !!r?.canDelete };
  });
}

export async function setRoleDefault(actor: Actor, input: z.output<typeof SetRoleDefaultInput>) {
  assertCan(actor, "admin.roleDefaults");
  const view = input.view || input.create || input.update || input.delete;
  return mutate(actor, async (tx) => {
    const before = await tx.roleDocPermission.findUnique({ where: { role: input.role } });
    const data = { canView: view, canCreate: input.create, canUpdate: input.update, canDelete: input.delete };
    await tx.roleDocPermission.upsert({
      where: { role: input.role },
      create: { role: input.role, ...data },
      update: data,
    });
    await recomputeResolvedPermissions(tx);
    await audit(tx, {
      action: "permission.role_default.update",
      entityType: "role",
      entityId: input.role,
      before: before && {
        view: before.canView,
        create: before.canCreate,
        update: before.canUpdate,
        delete: before.canDelete,
      },
      after: { view, create: input.create, update: input.update, delete: input.delete },
    });
  });
}
