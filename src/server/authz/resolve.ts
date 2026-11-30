/**
 * Pure docs-permission resolution (PLAN.md §5.2, decisions 6 and 14). No I/O: the DB layer
 * (resolved-permissions.ts) loads the tree, calls this, and writes the diff.
 *
 * Rules, per principal (a role, or an Entra group used in some override):
 *  1. An entity WITH overrides grants exactly what its rows list for that principal (else nothing).
 *  2. Otherwise it inherits: page → chapter (if any) → book.
 *  3. A book without overrides = OR across the shelves it sits on; a book on no shelf
 *     uses the role defaults.
 *  4. A shelf without overrides uses the role defaults.
 * Groups have no defaults: they only gain access through overrides. A user's permission is
 * the OR across all their principals (computed at query time).
 */

export interface Perm {
  view: boolean;
  create: boolean;
  update: boolean;
  delete: boolean;
}

export const NONE: Perm = Object.freeze({ view: false, create: false, update: false, delete: false });

export type PrincipalKey = string; // "role:AGENT" | "group:<uuid>"
/** Overrides on one entity, by principal. `undefined` = the entity has no overrides. */
export type Overrides = ReadonlyMap<PrincipalKey, Perm> | undefined;

export interface DocTree {
  shelves: ReadonlyArray<{ id: string; overrides: Overrides }>;
  books: ReadonlyArray<{ id: string; shelfIds: readonly string[]; overrides: Overrides }>;
  chapters: ReadonlyArray<{ id: string; bookId: string; overrides: Overrides }>;
  pages: ReadonlyArray<{ id: string; bookId: string; chapterId: string | null; overrides: Overrides }>;
}

export type EntityKind = "SHELF" | "BOOK" | "CHAPTER" | "PAGE";

export interface ResolvedRow extends Perm {
  entityType: EntityKind;
  entityId: string;
  principalKey: PrincipalKey;
}

export function or(a: Perm, b: Perm): Perm {
  return {
    view: a.view || b.view,
    create: a.create || b.create,
    update: a.update || b.update,
    delete: a.delete || b.delete,
  };
}

export function any(p: Perm): boolean {
  return p.view || p.create || p.update || p.delete;
}

/** Every principal that can matter: all role keys plus every group named in any override. */
export function principalsOf(tree: DocTree, roleDefaults: ReadonlyMap<PrincipalKey, Perm>): PrincipalKey[] {
  const keys = new Set<PrincipalKey>(roleDefaults.keys());
  const collect = (o: Overrides) => o?.forEach((_v, k) => keys.add(k));
  tree.shelves.forEach((s) => collect(s.overrides));
  tree.books.forEach((b) => collect(b.overrides));
  tree.chapters.forEach((c) => collect(c.overrides));
  tree.pages.forEach((p) => collect(p.overrides));
  return [...keys].sort();
}

/**
 * Resolves every entity for every principal. Returns only rows that grant something;
 * a missing row means no access.
 */
export function resolveAll(tree: DocTree, roleDefaults: ReadonlyMap<PrincipalKey, Perm>): ResolvedRow[] {
  const principals = principalsOf(tree, roleDefaults);
  const rows: ResolvedRow[] = [];
  const shelfById = new Map(tree.shelves.map((s) => [s.id, s]));
  const bookPerm = new Map<string, Map<PrincipalKey, Perm>>();
  const chapterPerm = new Map<string, Map<PrincipalKey, Perm>>();

  const fromOverrides = (o: NonNullable<Overrides>, p: PrincipalKey) => o.get(p) ?? NONE;
  const defaultFor = (p: PrincipalKey) => roleDefaults.get(p) ?? NONE;
  const push = (entityType: EntityKind, entityId: string, principalKey: PrincipalKey, perm: Perm) => {
    if (any(perm)) rows.push({ entityType, entityId, principalKey, ...perm });
  };

  const shelfPerm = (shelfId: string, p: PrincipalKey): Perm => {
    const s = shelfById.get(shelfId);
    if (!s) return NONE; // deleted / unknown shelf contributes nothing
    return s.overrides ? fromOverrides(s.overrides, p) : defaultFor(p);
  };

  for (const s of tree.shelves) for (const p of principals) push("SHELF", s.id, p, shelfPerm(s.id, p));

  for (const b of tree.books) {
    const perms = new Map<PrincipalKey, Perm>();
    const liveShelves = b.shelfIds.filter((id) => shelfById.has(id));
    for (const p of principals) {
      let perm: Perm;
      if (b.overrides) perm = fromOverrides(b.overrides, p);
      else if (liveShelves.length === 0) perm = defaultFor(p);
      else perm = liveShelves.reduce((acc, sid) => or(acc, shelfPerm(sid, p)), NONE);
      perms.set(p, perm);
      push("BOOK", b.id, p, perm);
    }
    bookPerm.set(b.id, perms);
  }

  for (const c of tree.chapters) {
    const perms = new Map<PrincipalKey, Perm>();
    for (const p of principals) {
      const perm = c.overrides ? fromOverrides(c.overrides, p) : (bookPerm.get(c.bookId)?.get(p) ?? NONE);
      perms.set(p, perm);
      push("CHAPTER", c.id, p, perm);
    }
    chapterPerm.set(c.id, perms);
  }

  for (const pg of tree.pages) {
    for (const p of principals) {
      const inherited = pg.chapterId
        ? (chapterPerm.get(pg.chapterId)?.get(p) ?? NONE)
        : (bookPerm.get(pg.bookId)?.get(p) ?? NONE);
      push("PAGE", pg.id, p, pg.overrides ? fromOverrides(pg.overrides, p) : inherited);
    }
  }

  return rows;
}
