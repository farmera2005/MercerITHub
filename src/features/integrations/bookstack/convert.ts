import "server-only";
import { getSchema } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { JSDOM } from "jsdom";
import { ensureBlockIds } from "@/features/docs/content/ids";
import type { PMDoc, PMNode } from "@/features/docs/content/types";
import { docExtensions } from "@/features/docs/editor/extensions";

/**
 * BookStack page → ProseMirror document (PLAN.md §5.7 step 2).
 *
 * Input is the page's `export/html` (images embedded as data URIs, works pre-v23). `bkmrk-` ids
 * are kept as anchors, so old `#bkmrk-…` fragments keep working.
 *
 * Includes: BookStack before v23 returns every page with `{{@id#anchor}}` tags already expanded
 * (API `html` and exports alike). Markdown pages still carry the tags in their `markdown`, so
 * there the expanded block is found by the included section's text and turned back into an
 * include node. WYSIWYG pages keep the included text as a copy (decision 21).
 *
 * Pure apart from parsing: links and includes are resolved through callbacks, and images come
 * back as placeholders (`bsimg:N`) for the importer to store and swap in.
 */

const schema = getSchema(docExtensions());
const pmParser = PMDOMParser.fromSchema(schema);

export interface LinkTarget {
  href: string;
  pageId?: string;
  anchor?: string;
}

export interface ConvertContext {
  /** BookStack base URL; links to this host (or relative links) are BookStack links. */
  baseUrl: string;
  /** Maps a BookStack path (+ #anchor) to its new location; null when it isn't imported. */
  resolveLink(path: string, anchor: string | undefined): LinkTarget | null;
  /** New page id for a BookStack page id (for includes). */
  resolveInclude(bsPageId: number): string | null;
  /** Text of the included section (BookStack page id + bkmrk anchor), to find where it was expanded. */
  includeSourceText(bsPageId: number, anchor: string | undefined): string | null;
}

export interface ExtractedImage {
  placeholder: string;
  data: Buffer;
  contentType: string;
  filename: string;
}

export interface ConvertResult {
  doc: PMDoc;
  images: ExtractedImage[];
  warnings: string[];
  /** BookStack links that point at things that weren't imported. */
  unresolvedLinks: string[];
}

const INCLUDE_TAG = /\{\{@(\d+)(?:#([^}\s]+))?\}\}/g;
const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

/** The article body of an export/html document (without the title and the metadata footer). */
function exportBody(document: Document): Element {
  const content =
    document.querySelector(".page-content > div[dir]") ?? document.querySelector(".page-content") ?? document.body;
  content.querySelector("h1#bkmrk-page-title")?.remove();
  for (const el of [...content.querySelectorAll(':scope > div[style*="clear"]')]) el.remove();
  return content;
}

/** Include tags in a Markdown page's source, in order. */
export function includeTags(markdown: string | null | undefined): Array<{ pageId: number; anchor?: string }> {
  if (!markdown) return [];
  return [...markdown.matchAll(INCLUDE_TAG)].map((m) => ({ pageId: Number(m[1]), anchor: m[2] }));
}

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

export function convertBookStackPage(
  exportHtml: string,
  markdown: string | null | undefined,
  ctx: ConvertContext,
): ConvertResult {
  const { document } = new JSDOM(exportHtml).window;
  const body = exportBody(document);
  const warnings: string[] = [];
  const unresolvedLinks: string[] = [];
  const images: ExtractedImage[] = [];
  const base = new URL(ctx.baseUrl.endsWith("/") ? ctx.baseUrl : `${ctx.baseUrl}/`);

  // 1. Includes (Markdown pages): find each expanded section by its text and put the include back.
  const used = new Set<Element>();
  for (const inc of includeTags(markdown)) {
    const text = norm(ctx.includeSourceText(inc.pageId, inc.anchor));
    const el = text
      ? [...body.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, pre, blockquote, table")].find(
          (e) => !used.has(e) && norm(e.textContent) === text,
        )
      : undefined;
    const pageId = ctx.resolveInclude(inc.pageId);
    if (!el || !pageId) {
      warnings.push(
        `Include of BookStack page ${inc.pageId}${inc.anchor ? `#${inc.anchor}` : ""} couldn't be restored; its text was imported as a copy.`,
      );
      continue;
    }
    used.add(el);
    const div = document.createElement("div");
    div.setAttribute("data-include", "");
    div.setAttribute("data-page-id", pageId);
    if (inc.anchor) div.setAttribute("data-anchor", inc.anchor);
    div.textContent = inc.anchor ? `section ${inc.anchor}` : "page";
    if (el.id) div.id = el.id;
    el.replaceWith(div);
  }

  // 2. Images: data URIs become placeholders the importer swaps for stored attachments.
  for (const img of [...body.querySelectorAll("img")]) {
    const src = img.getAttribute("src") ?? "";
    const m = /^data:([\w/+.-]+);base64,(.*)$/s.exec(src);
    if (m) {
      const n = images.length;
      const contentType = m[1]!.toLowerCase();
      const alt = img.getAttribute("alt")?.trim();
      images.push({
        placeholder: `bsimg:${n}`,
        data: Buffer.from(m[2]!, "base64"),
        contentType,
        filename: `${(alt || `image-${n + 1}`).replace(/[^\w.-]+/g, "-").slice(0, 60)}.${EXT[contentType] ?? "bin"}`,
      });
      img.setAttribute("src", `bsimg:${n}`);
    } else if (src) {
      warnings.push(`An image wasn't embedded by BookStack and links to ${src.slice(0, 120)}.`);
    }
    img.removeAttribute("width");
    img.removeAttribute("height");
  }
  // draw.io diagrams: keep the rendered image only.
  for (const d of [...body.querySelectorAll("[drawio-diagram]")]) d.removeAttribute("drawio-diagram");

  // 3. Links: BookStack URLs → new pages (with pageId/anchor); others stay as they are.
  for (const a of [...body.querySelectorAll("a[href]")]) {
    const href = a.getAttribute("href")!;
    if (href.startsWith("#")) continue; // same-page anchor; bkmrk ids are kept
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (url.host !== base.host || !/^https?:$/.test(url.protocol)) continue;
    const basePath = base.pathname.replace(/\/$/, "");
    const path = url.pathname.startsWith(basePath) ? url.pathname.slice(basePath.length) || "/" : url.pathname;
    const anchor = url.hash ? decodeURIComponent(url.hash.slice(1)) : undefined;
    const target = ctx.resolveLink(path, anchor);
    if (!target) {
      unresolvedLinks.push(href);
      continue;
    }
    a.setAttribute("href", target.href);
    if (target.pageId) a.setAttribute("data-page-id", target.pageId);
    if (target.anchor) a.setAttribute("data-anchor", target.anchor);
  }

  // 4. BookStack markup → what our schema parses.
  for (const details of [...body.querySelectorAll("details")]) {
    const summary = details.querySelector(":scope > summary");
    const wrap = document.createElement("div");
    wrap.setAttribute("data-type", "detailsContent");
    for (const child of [...details.childNodes]) if (child !== summary) wrap.appendChild(child);
    details.appendChild(wrap);
  }
  for (const li of [...body.querySelectorAll("li.task-list-item")]) {
    const box = li.querySelector('input[type="checkbox"]');
    li.setAttribute("data-type", "taskItem");
    li.setAttribute("data-checked", box?.hasAttribute("checked") ? "true" : "false");
    box?.remove();
    li.parentElement?.setAttribute("data-type", "taskList");
  }

  const parsed = pmParser.parse(body).toJSON() as PMDoc;
  return { doc: ensureBlockIds(dropEmptyParagraphs(parsed)), images, warnings, unresolvedLinks };
}

/** Lifting images out of paragraphs leaves empty paragraphs behind; drop those without an id. */
function dropEmptyParagraphs(doc: PMDoc): PMDoc {
  const content = doc.content.filter(
    (n, i, all) =>
      !(
        n.type === "paragraph" &&
        !n.content?.length &&
        !(typeof n.attrs?.id === "string" && n.attrs.id) &&
        all.length > 1
      ),
  );
  return { ...doc, content: content.length ? content : [{ type: "paragraph" }] };
}

/** Swaps image placeholders for stored files (or drops images that couldn't be stored). */
export function replaceImagePlaceholders(doc: PMDoc, urls: Map<string, string>): PMDoc {
  const walk = (n: PMNode): PMNode | null => {
    if (n.type === "image" && typeof n.attrs?.src === "string" && n.attrs.src.startsWith("bsimg:")) {
      const url = urls.get(n.attrs.src);
      return url ? { ...n, attrs: { ...n.attrs, src: url } } : null;
    }
    if (!n.content) return n;
    return { ...n, content: n.content.map(walk).filter((x): x is PMNode => x !== null) };
  };
  return { ...doc, content: doc.content.map(walk).filter((x): x is PMNode => x !== null) };
}
