import "server-only";
import { zipSync } from "fflate";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { config } from "@/server/config";
import { baseUrlFor } from "@/server/site";
import { AppError } from "@/server/errors";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import { storage } from "@/server/storage";
import { formatDateTime } from "@/lib/format";
import { slugify } from "@/lib/slug";
import { docToMarkdown } from "../content/markdown";
import type { PMDoc, PMNode } from "../content/types";
import { checkDownload } from "../service/attachments";
import { collectExport, type ExportBundle, type ExportRef } from "./collect";
import { EXPORT_CSS } from "./export-css";

export type ExportFormat = "MARKDOWN" | "HTML" | "PDF";

export interface ExportFile {
  filename: string;
  contentType: string;
  body: Uint8Array;
}

const FILE_ID = /\/api\/files\/([0-9a-f-]{36})/;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** The site's address for absolute links; set at the start of each render (exports run in the worker). */
let base = "";
const appUrl = () => base;

interface Image {
  id: string;
  filename: string;
  contentType: string;
  data: Buffer;
}

/** Images referenced by the export that this viewer may download (clean, permitted). */
async function loadImages(actor: Actor, ids: Iterable<string>): Promise<Map<string, Image>> {
  const out = new Map<string, Image>();
  for (const id of new Set(ids)) {
    try {
      const a = await checkDownload(actor, id);
      if (a.kind !== "IMAGE" || Number(a.sizeBytes) > MAX_IMAGE_BYTES) continue;
      const chunks: Buffer[] = [];
      for await (const c of storage().get(a.storageKey)) chunks.push(Buffer.from(c as Buffer));
      out.set(id, { id, filename: a.filename, contentType: a.contentType, data: Buffer.concat(chunks) });
    } catch {
      // Not viewable, not scanned clean, or missing: the export keeps the plain link.
    }
  }
  return out;
}

const pagesOf = (b: ExportBundle) => b.sections.flatMap((s) => s.pages);

/** Links between pages in this export stay inside it; other app links become absolute URLs. */
function linkRewriter(b: ExportBundle) {
  const inBundle = new Map(pagesOf(b).map((p) => [p.slug, p.id]));
  return (href: string, inside: (pageId: string, anchor: string | undefined) => string) => {
    const m = /^\/books\/([^/]+)\/page\/([^/#?]+)(?:#(.+))?$/.exec(href);
    if (m && m[1] === b.book.slug && inBundle.has(m[2]!)) return inside(inBundle.get(m[2]!)!, m[3]);
    return href.startsWith("/") ? appUrl() + href : href;
  };
}

// ── HTML (and PDF)

export async function renderHtml(actor: Actor, b: ExportBundle): Promise<string> {
  base = await baseUrlFor();
  const pages = pagesOf(b);
  const imageIds = pages.flatMap((p) =>
    [...p.html.matchAll(new RegExp(`<img\\b[^>]*\\bsrc="${FILE_ID.source}"`, "g"))].map((m) => m[1]!),
  );
  const images = await loadImages(actor, imageIds);
  const rewrite = linkRewriter(b);
  const fixHtml = (html: string) =>
    html
      .replace(/(<img\b[^>]*\bsrc=")\/api\/files\/([0-9a-f-]{36})"/g, (whole, pre: string, id: string) => {
        const img = images.get(id);
        return img
          ? `${pre}data:${img.contentType};base64,${img.data.toString("base64")}"`
          : `${pre}${appUrl()}/api/files/${id}"`;
      })
      .replace(/\bhref="([^"]*)"/g, (_w, href: string) => {
        const decoded = href.replace(/&amp;/g, "&");
        return `href="${esc(rewrite(decoded, (pageId, anchor) => `#${anchor ?? `page-${pageId}`}`))}"`;
      });
  const multi = b.type !== "PAGE";
  const exportedAt = `Exported ${formatDateTime(new Date())} by ${actor.displayName}`;
  const meta = (p: (typeof pages)[number]) =>
    `<p class="page-meta">${p.publishedAt ? `Updated ${esc(formatDateTime(p.publishedAt))}` : ""}${p.author ? ` by ${esc(p.author)}` : ""}</p>`;
  const article = (p: (typeof pages)[number], first: boolean) =>
    `<article class="export-page${multi && !first ? " break-before" : ""}" id="page-${p.id}">
<h1 class="page-title">${esc(p.title)}</h1>${meta(p)}${p.isSensitive ? `<p class="sensitive">Handle with care. Don't forward outside IT.</p>` : ""}
<div class="doc-content">${fixHtml(p.html)}</div></article>`;

  let body = "";
  if (multi) {
    const toc = b.sections
      .map((s) => {
        const items = s.pages.map((p) => `<li><a href="#page-${p.id}">${esc(p.title)}</a></li>`).join("");
        return s.chapter ? `<li class="chapter">${esc(s.chapter.name)}</li>${items}` : items;
      })
      .join("");
    body += `<header class="export-cover"><p class="export-meta">${esc(config().APP_NAME)} · ${esc(b.type === "BOOK" ? "Book" : `Chapter in ${b.book.name}`)} · ${esc(exportedAt)}</p>
<h1>${esc(b.title)}</h1>${b.description ? `<p class="description">${esc(b.description)}</p>` : ""}
<ol class="export-toc">${toc}</ol>${b.skipped ? `<p class="export-note">${b.skipped} page${b.skipped === 1 ? " is" : "s are"} not included (not published, or not visible to you).</p>` : ""}</header>`;
    let first = true;
    for (const s of b.sections) {
      if (s.chapter && b.type === "BOOK") {
        body += `<h2 class="chapter-title${first ? "" : " break-before"}">${esc(s.chapter.name)}</h2>`;
        if (s.chapter.description) body += `<p class="export-note">${esc(s.chapter.description)}</p>`;
        first = true;
      }
      for (const p of s.pages) {
        body += article(p, first);
        first = false;
      }
    }
  } else {
    body += `<p class="export-meta">${esc(config().APP_NAME)} · ${esc(b.book.name)} · ${esc(exportedAt)}</p>`;
    body += article(pages[0]!, true);
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(b.title)}</title><style>${EXPORT_CSS}</style></head>
<body>${body}</body></html>`;
}

/** HTML → PDF through Gotenberg (headless Chromium in its own container). */
export async function htmlToPdf(html: string, title: string): Promise<Uint8Array> {
  const form = new FormData();
  form.append("files", new Blob([html], { type: "text/html" }), "index.html");
  form.append(
    "files",
    new Blob(
      [
        `<html><head><style>body{font-family:system-ui,sans-serif;font-size:8px;color:#666;margin:0 14mm}` +
          `table{width:100%;border-collapse:collapse}td{padding:0}td+td{text-align:right;white-space:nowrap}</style></head>` +
          `<body><table><tr><td>${esc(title)}</td><td>Page <span class="pageNumber"></span> of <span class="totalPages"></span></td></tr></table></body></html>`,
      ],
      { type: "text/html" },
    ),
    "footer.html",
  );
  form.append("preferCssPageSize", "true");
  form.append("printBackground", "true");
  form.append("marginBottom", "0.7");
  form.append("skipNetworkIdleEvent", "true");
  const res = await fetch(new URL("/forms/chromium/convert/html", config().GOTENBERG_URL), {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(120_000),
  }).catch((err: unknown) => {
    logger.error({ err }, "gotenberg unreachable");
    throw new AppError(
      503,
      "Service unavailable",
      "PDF export is unavailable right now. Try HTML, or try again later.",
    );
  });
  if (!res.ok) {
    logger.error({ status: res.status }, "gotenberg conversion failed");
    throw new AppError(502, "Bad gateway", "The PDF couldn't be generated. Try again, or export HTML instead.");
  }
  return new Uint8Array(await res.arrayBuffer());
}

// ── Markdown

function mapDoc(doc: PMDoc, fn: (n: PMNode) => PMNode): PMDoc {
  const walk = (n: PMNode): PMNode => {
    const mapped = fn(n);
    return mapped.content ? { ...mapped, content: mapped.content.map(walk) } : mapped;
  };
  return { ...doc, content: doc.content.map(walk) };
}

function imageIdsIn(doc: PMDoc): string[] {
  const ids: string[] = [];
  mapDoc(doc, (n) => {
    const m = n.type === "image" ? FILE_ID.exec(String(n.attrs?.src ?? "")) : null;
    if (m) ids.push(m[1]!);
    return n;
  });
  return ids;
}

async function renderMarkdown(actor: Actor, b: ExportBundle): Promise<ExportFile> {
  base = await baseUrlFor();
  const rewrite = linkRewriter(b);
  const pages = pagesOf(b);
  const zip = b.type !== "PAGE";
  const images = zip
    ? await loadImages(
        actor,
        pages.flatMap((p) => imageIdsIn(p.doc)),
      )
    : new Map<string, Image>();
  const imageName = (img: Image) =>
    `images/${img.id.slice(0, 8)}-${slugify(img.filename.replace(/\.[^.]+$/, ""))}${/\.[a-z0-9]+$/i.exec(img.filename)?.[0] ?? ""}`;

  // Where each page lands in the zip (for links between exported pages).
  // Top-level pages and chapter folders share one sequence (book order); pages inside a chapter
  // folder are numbered from 01.
  const fileOf = new Map<string, string>();
  const nn = (n: number) => String(n).padStart(2, "0");
  let top = 0;
  for (const s of b.sections) {
    if (s.chapter) {
      const dir = `${nn(++top)}-${s.chapter.slug}/`;
      s.pages.forEach((p, i) => fileOf.set(p.id, `${dir}${nn(i + 1)}-${p.slug}.md`));
    } else {
      for (const p of s.pages) fileOf.set(p.id, `${nn(++top)}-${p.slug}.md`);
    }
  }

  const toMd = (p: (typeof pages)[number], from: string) => {
    const depth = from.split("/").length - 1;
    const up = "../".repeat(depth);
    const doc = mapDoc(p.doc, (n) => {
      if (n.type === "image") {
        const m = FILE_ID.exec(String(n.attrs?.src ?? ""));
        const img = m ? images.get(m[1]!) : undefined;
        const src = img ? up + imageName(img) : m ? `${appUrl()}/api/files/${m[1]}` : n.attrs?.src;
        return { ...n, attrs: { ...n.attrs, src } };
      }
      if (n.type === "text" && n.marks?.some((mk) => mk.type === "link")) {
        return {
          ...n,
          marks: n.marks.map((mk) =>
            mk.type === "link"
              ? {
                  ...mk,
                  attrs: {
                    href: rewrite(String(mk.attrs?.href ?? ""), (pageId, anchor) =>
                      zip ? `${up}${fileOf.get(pageId)}${anchor ? `#${anchor}` : ""}` : `#${anchor ?? ""}`,
                    ),
                  },
                }
              : mk,
          ),
        };
      }
      return n;
    });
    const sensitive = p.isSensitive ? "> **Sensitive.** Handle with care. Don't forward outside IT.\n\n" : "";
    return `# ${p.title}\n\n${sensitive}${docToMarkdown(doc).trim()}\n`;
  };

  if (!zip) {
    const p = pages[0]!;
    return { filename: `${p.slug}.md`, contentType: "text/markdown; charset=utf-8", body: Buffer.from(toMd(p, "")) };
  }
  const root = slugify(b.title);
  const enc = (s: string) => new TextEncoder().encode(s);
  const files: Record<string, Uint8Array> = {};
  const toc = b.sections
    .map((s) => {
      const items = s.pages.map((p) => `- [${p.title}](${encodeURI(fileOf.get(p.id)!)})`).join("\n");
      return s.chapter ? `## ${s.chapter.name}\n\n${items}` : items;
    })
    .join("\n\n");
  files[`${root}/README.md`] = enc(
    `# ${b.title}\n\n${b.description ? `${b.description}\n\n` : ""}${toc}\n\n` +
      `_Exported from ${config().APP_NAME} on ${formatDateTime(new Date())}.` +
      `${b.skipped ? ` ${b.skipped} page(s) not included (not published, or not visible to you).` : ""}_\n`,
  );
  for (const p of pages) files[`${root}/${fileOf.get(p.id)}`] = enc(toMd(p, fileOf.get(p.id)!));
  for (const img of images.values()) files[`${root}/${imageName(img)}`] = new Uint8Array(img.data);
  return { filename: `${root}.zip`, contentType: "application/zip", body: zipSync(files, { level: 6 }) };
}

// ── entry point

/**
 * Builds an export for this viewer and audits it. Page and chapter exports are built in the
 * request; book exports go through the worker (see jobs.ts) but use this same function.
 */
export async function renderExport(actor: Actor, ref: ExportRef, format: ExportFormat): Promise<ExportFile> {
  const bundle = await collectExport(actor, ref);
  const name = bundle.type === "PAGE" ? bundle.sections[0]!.pages[0]!.slug : slugify(bundle.title);
  let file: ExportFile;
  if (format === "MARKDOWN") {
    file = await renderMarkdown(actor, bundle);
  } else {
    const html = await renderHtml(actor, bundle);
    file =
      format === "HTML"
        ? { filename: `${name}.html`, contentType: "text/html; charset=utf-8", body: Buffer.from(html) }
        : { filename: `${name}.pdf`, contentType: "application/pdf", body: await htmlToPdf(html, bundle.title) };
  }
  const pages = pagesOf(bundle);
  await mutate(actor, async (tx) => {
    await audit(tx, {
      action: "docs.export",
      entityType: ref.type.toLowerCase(),
      entityId: ref.id,
      summary: `${bundle.title} (${format})`,
      after: {
        format,
        pages: pages.length,
        skipped: bundle.skipped,
        sensitivePageIds: pages.filter((p) => p.isSensitive).map((p) => p.id),
      },
    });
  });
  return file;
}
