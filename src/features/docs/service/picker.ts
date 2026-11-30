import "server-only";
import type { Actor } from "@/server/actor";
import { visibleIds } from "@/server/authz";
import { db } from "@/server/db";
import { pageUrl } from "../urls";

export interface PickerPage {
  id: string;
  title: string;
  book: string;
  url: string;
  headings: Array<{ anchor: string; text: string }>;
}

/** Pages (and their headings) for the editor's link and include pickers. */
export async function searchPagesForPicker(actor: Actor, q: string): Promise<PickerPage[]> {
  const ids = await visibleIds(actor, "PAGE");
  const pages = await db.page.findMany({
    where: {
      id: { in: [...ids] },
      deletedAt: null,
      publishedRevisionId: { not: null },
      title: { contains: q.trim(), mode: "insensitive" },
    },
    orderBy: { title: "asc" },
    take: 15,
    select: { id: true, title: true, slug: true, book: { select: { name: true, slug: true } } },
  });
  const headings = await db.pageBlock.findMany({
    where: { pageId: { in: pages.map((p) => p.id) }, kind: "HEADING" },
    orderBy: { position: "asc" },
    select: { pageId: true, anchor: true, text: true },
  });
  return pages.map((p) => ({
    id: p.id,
    title: p.title,
    book: p.book.name,
    url: pageUrl(p.book.slug, p.slug),
    headings: headings.filter((h) => h.pageId === p.id).map((h) => ({ anchor: h.anchor, text: h.text })),
  }));
}
