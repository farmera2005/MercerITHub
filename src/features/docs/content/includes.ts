import "server-only";
import type { Actor } from "@/server/actor";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { pageUrl } from "../urls";
import { renderDocHtml } from "./render";
import type { PMDoc, PMNode } from "./types";

const MAX_DEPTH = 3;
const PLACEHOLDER = /<div\b([^>]*?)\bdata-include="([^"#]+)(?:#([^"]*))?"([^>]*)>[\s\S]*?<\/div>/g;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The part of a document an include points at: a heading's whole section, one block, or everything. */
export function selectSection(doc: PMDoc, anchor?: string | null): PMDoc | null {
  if (!anchor) return doc;
  const top = doc.content;
  const i = top.findIndex((n) => n.attrs?.id === anchor);
  if (i >= 0) {
    const node = top[i]!;
    if (node.type !== "heading") return { type: "doc", content: [node] };
    const level = Number(node.attrs?.level ?? 1);
    let end = i + 1;
    while (end < top.length && !(top[end]!.type === "heading" && Number(top[end]!.attrs?.level ?? 1) <= level)) end++;
    return { type: "doc", content: top.slice(i, end) };
  }
  // A nested block (list item paragraph, table, …): include just that block.
  let found: PMNode | null = null;
  const walk = (n: PMNode) => {
    if (found) return;
    if (n.attrs?.id === anchor) found = n;
    else n.content?.forEach(walk);
  };
  top.forEach(walk);
  if (!found) return null;
  const f = found as PMNode;
  const wrapped =
    f.type === "paragraph" || f.type === "table" || f.type === "codeBlock" || f.type === "heading"
      ? f
      : { type: "paragraph", content: [] };
  return { type: "doc", content: [wrapped] };
}

const cache = new Map<string, string>(); // revisionId#anchor → rendered HTML (revisions are immutable)

/**
 * Replaces include placeholders in rendered page HTML with the included section, for this
 * viewer: sections they can't view become a placeholder. Nested includes resolve up to 3
 * levels; cycles stop. Included element ids are dropped so anchors stay unique.
 */
export async function resolveIncludes(
  actor: Actor,
  html: string,
  depth = 0,
  seen: ReadonlySet<string> = new Set(),
): Promise<string> {
  const matches = [...html.matchAll(PLACEHOLDER)];
  if (matches.length === 0) return html;
  let out = html;
  for (const m of matches) {
    const [whole, , pageId, anchor] = m;
    let replacement: string;
    if (depth >= MAX_DEPTH || seen.has(pageId!)) {
      replacement = `<div class="include doc-include-denied" data-include="">Included content isn't shown here (too deeply nested or circular).</div>`;
    } else if (!(await can(actor, "view", { type: "PAGE", id: pageId! }))) {
      replacement = `<div class="include doc-include-denied" data-include="">Included content you don't have access to.</div>`;
    } else {
      const page = await db.page.findFirst({
        where: { id: pageId, deletedAt: null },
        select: {
          id: true,
          title: true,
          slug: true,
          book: { select: { slug: true, name: true } },
          publishedRevision: { select: { id: true, contentJson: true } },
        },
      });
      const rev = page?.publishedRevision;
      if (!page || !rev) {
        replacement = `<div class="include doc-include-denied" data-include="">The included page has no published content.</div>`;
      } else {
        const key = `${rev.id}#${anchor ?? ""}`;
        let inner = cache.get(key);
        if (inner === undefined) {
          const section = selectSection(rev.contentJson as unknown as PMDoc, anchor);
          inner = section ? await renderDocHtml(section) : "";
          if (cache.size > 500) cache.clear();
          cache.set(key, inner);
        }
        if (!inner) {
          replacement = `<div class="include doc-include-denied" data-include="">The included section no longer exists.</div>`;
        } else {
          const nested = await resolveIncludes(actor, inner, depth + 1, new Set([...seen, pageId!]));
          const href = pageUrl(page.book.slug, page.slug, anchor || undefined);
          replacement =
            `<div class="include" data-include="${esc(pageId!)}">${nested.replace(/\sid="[^"]*"/g, "")}` +
            `<p class="doc-include-source">From <a href="${esc(href)}">${esc(page.book.name)} › ${esc(page.title)}</a></p></div>`;
        }
      }
    }
    out = out.replace(whole, replacement);
  }
  return out;
}

/**
 * The JSON counterpart of resolveIncludes(), for Markdown exports: include nodes become the
 * included blocks (followed by a "From …" line), or a note when this viewer can't see them.
 */
export async function inlineIncludes(
  actor: Actor,
  doc: PMDoc,
  depth = 0,
  seen: ReadonlySet<string> = new Set(),
): Promise<PMDoc> {
  const note = (text: string): PMNode => ({
    type: "paragraph",
    content: [{ type: "text", text, marks: [{ type: "italic" }] }],
  });
  async function expand(node: PMNode): Promise<PMNode[]> {
    if (node.type === "include") {
      const pageId = String(node.attrs?.pageId ?? "");
      const anchor = (node.attrs?.anchor as string | null) ?? null;
      if (depth >= MAX_DEPTH || seen.has(pageId))
        return [note("Included content isn't shown here (too deeply nested or circular).")];
      if (!pageId || !(await can(actor, "view", { type: "PAGE", id: pageId }))) {
        return [note("Included content you don't have access to.")];
      }
      const page = await db.page.findFirst({
        where: { id: pageId, deletedAt: null },
        select: {
          title: true,
          slug: true,
          book: { select: { slug: true, name: true } },
          publishedRevision: { select: { contentJson: true } },
        },
      });
      const section = page?.publishedRevision
        ? selectSection(page.publishedRevision.contentJson as unknown as PMDoc, anchor)
        : null;
      if (!page || !section) return [note("The included section is no longer available.")];
      const nested = await inlineIncludes(actor, section, depth + 1, new Set([...seen, pageId]));
      const href = pageUrl(page.book.slug, page.slug, anchor ?? undefined);
      return [
        ...nested.content,
        {
          type: "paragraph",
          content: [
            { type: "text", text: "From ", marks: [{ type: "italic" }] },
            {
              type: "text",
              text: `${page.book.name} › ${page.title}`,
              marks: [{ type: "italic" }, { type: "link", attrs: { href } }],
            },
          ],
        },
      ];
    }
    if (!node.content) return [node];
    const children: PMNode[] = [];
    for (const c of node.content) children.push(...(await expand(c)));
    return [{ ...node, content: children }];
  }
  const content: PMNode[] = [];
  for (const n of doc.content) content.push(...(await expand(n)));
  return { ...doc, content };
}
