import "server-only";
import type { EntityType, Role } from "@/generated/prisma/enums";
import { db, type Tx } from "../db";
import { NONE, resolveAll, type DocTree, type Perm, type PrincipalKey, type ResolvedRow } from "./resolve";

type Client = Tx | typeof db;

const overrideKey = (o: { principalType: string; role: Role | null; groupId: string | null }): PrincipalKey =>
  o.principalType === "ROLE" ? `role:${o.role}` : `group:${o.groupId}`;

/** Loads the live docs tree (soft-deleted entities excluded) with overrides and role defaults. */
export async function loadDocTree(client: Client): Promise<{ tree: DocTree; defaults: Map<PrincipalKey, Perm> }> {
  const [shelves, books, chapters, pages, overrides, roleDefaults] = await Promise.all([
    client.shelf.findMany({ where: { deletedAt: null }, select: { id: true } }),
    client.book.findMany({
      where: { deletedAt: null },
      select: { id: true, shelves: { select: { shelfId: true } } },
    }),
    client.chapter.findMany({ where: { deletedAt: null }, select: { id: true, bookId: true } }),
    client.page.findMany({ where: { deletedAt: null }, select: { id: true, bookId: true, chapterId: true } }),
    client.permissionOverride.findMany({ where: { OR: [{ groupId: null }, { group: { isActive: true } }] } }),
    client.roleDocPermission.findMany(),
  ]);

  const byEntity = new Map<string, Map<PrincipalKey, Perm>>();
  for (const o of overrides) {
    const id = o.shelfId ?? o.bookId ?? o.chapterId ?? o.pageId!;
    const m = byEntity.get(id) ?? new Map<PrincipalKey, Perm>();
    m.set(overrideKey(o), { view: o.canView, create: o.canCreate, update: o.canUpdate, delete: o.canDelete });
    byEntity.set(id, m);
  }
  // An entity whose only overrides point at deactivated groups still counts as "has overrides".
  const entitiesWithAnyOverride = new Set(
    (
      await client.permissionOverride.findMany({
        select: { shelfId: true, bookId: true, chapterId: true, pageId: true },
      })
    ).map((o) => o.shelfId ?? o.bookId ?? o.chapterId ?? o.pageId!),
  );
  const ov = (id: string) => byEntity.get(id) ?? (entitiesWithAnyOverride.has(id) ? new Map() : undefined);

  const tree: DocTree = {
    shelves: shelves.map((s) => ({ id: s.id, overrides: ov(s.id) })),
    books: books.map((b) => ({ id: b.id, shelfIds: b.shelves.map((s) => s.shelfId), overrides: ov(b.id) })),
    chapters: chapters.map((c) => ({ id: c.id, bookId: c.bookId, overrides: ov(c.id) })),
    pages: pages.map((p) => ({ id: p.id, bookId: p.bookId, chapterId: p.chapterId, overrides: ov(p.id) })),
  };
  const defaults = new Map<PrincipalKey, Perm>(
    (["REQUESTER", "AGENT", "APPROVER", "KNOWLEDGE_MANAGER", "ADMIN"] as Role[]).map((r) => {
      const d = roleDefaults.find((x) => x.role === r);
      return [
        `role:${r}`,
        d ? { view: d.canView, create: d.canCreate, update: d.canUpdate, delete: d.canDelete } : NONE,
      ];
    }),
  );
  return { tree, defaults };
}

/** Advisory lock id for recomputes ("ithubrp" as a number; any constant works). */
const RECOMPUTE_LOCK_KEY = 0x6974_6875_6272_70n;

const rowKey = (r: { entityType: string; entityId: string; principalKey: string }) =>
  `${r.entityType}|${r.entityId}|${r.principalKey}`;
const samePerm = (a: Perm, b: Perm) =>
  a.view === b.view && a.create === b.create && a.update === b.update && a.delete === b.delete;

export interface RecomputeResult {
  inserted: number;
  updated: number;
  deleted: number;
}

/**
 * Recomputes resolved_permissions for the whole docs tree and writes only the differences.
 * Call inside the same transaction as any change to overrides, role defaults, shelf
 * membership, moves, or entity create/delete/restore. With `dryRun` nothing is written
 * (the nightly verification job uses this to detect drift).
 */
export async function recomputeResolvedPermissions(
  client: Client,
  opts: { dryRun?: boolean } = {},
): Promise<RecomputeResult> {
  // One recompute at a time. Each diffs the whole tree against the stored rows, so two concurrent
  // transactions (two people creating pages) would each miss the other's uncommitted rows and
  // insert duplicates or delete the other's rows. The lock is held until this transaction ends;
  // the next waiter then reads the committed result (READ COMMITTED: each statement sees it).
  if (!opts.dryRun) await client.$executeRaw`SELECT pg_advisory_xact_lock(${RECOMPUTE_LOCK_KEY})`;
  const { tree, defaults } = await loadDocTree(client);
  const wanted = new Map<string, ResolvedRow>(resolveAll(tree, defaults).map((r) => [rowKey(r), r]));
  const existing = await client.resolvedPermission.findMany();
  const have = new Map(existing.map((r) => [rowKey(r), r]));

  const toInsert: ResolvedRow[] = [];
  const toUpdate: ResolvedRow[] = [];
  const toDelete: Array<{ entityType: EntityType; entityId: string; principalKey: string }> = [];
  for (const [k, w] of wanted) {
    const h = have.get(k);
    if (!h) toInsert.push(w);
    else if (!samePerm(w, { view: h.canView, create: h.canCreate, update: h.canUpdate, delete: h.canDelete }))
      toUpdate.push(w);
  }
  for (const [k, h] of have) if (!wanted.has(k)) toDelete.push(h);

  if (!opts.dryRun) {
    if (toDelete.length) {
      // Delete by (type, id, principal) in chunks.
      for (let i = 0; i < toDelete.length; i += 500) {
        const chunk = toDelete.slice(i, i + 500);
        await client.resolvedPermission.deleteMany({
          where: {
            OR: chunk.map((d) => ({ entityType: d.entityType, entityId: d.entityId, principalKey: d.principalKey })),
          },
        });
      }
    }
    const data = (r: ResolvedRow) => ({
      entityType: r.entityType,
      entityId: r.entityId,
      principalKey: r.principalKey,
      canView: r.view,
      canCreate: r.create,
      canUpdate: r.update,
      canDelete: r.delete,
    });
    for (let i = 0; i < toInsert.length; i += 1000) {
      await client.resolvedPermission.createMany({ data: toInsert.slice(i, i + 1000).map(data) });
    }
    for (const r of toUpdate) {
      await client.resolvedPermission.update({
        where: {
          entityType_entityId_principalKey: {
            entityType: r.entityType,
            entityId: r.entityId,
            principalKey: r.principalKey,
          },
        },
        data: { canView: r.view, canCreate: r.create, canUpdate: r.update, canDelete: r.delete },
      });
    }
  }
  return { inserted: toInsert.length, updated: toUpdate.length, deleted: toDelete.length };
}
