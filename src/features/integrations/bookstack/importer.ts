import "server-only";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import type { PMDoc, PMNode } from "@/features/docs/content/types";
import { setTags } from "@/features/docs/service/metadata";
import { savePage } from "@/features/docs/service/revisions";
import { uploadAttachment } from "@/features/docs/service/attachments";
import {
  createBook,
  createChapter,
  createPage,
  createShelf,
  movePage,
  reorderBook,
  setShelfBooks,
  updateBook,
  updateChapter,
} from "@/features/docs/service/structure";
import { bookUrl, chapterUrl, pageUrl, shelfUrl } from "@/features/docs/urls";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import {
  BookStackClient,
  BookStackDataError,
  BsAttachment,
  BsBook,
  BsChapter,
  BsPage,
  BsShelf,
  type BsFeatures,
  type BsTag,
} from "./client";
import { convertBookStackPage, replaceImagePlaceholders, type LinkTarget } from "./convert";

/**
 * BookStack → IT Hub import (PLAN.md §5.7). Safe to re-run: every source item is mapped in
 * `external_refs` (system "bookstack"), so a re-run updates changed items (a new revision only
 * when a page's content changed), skips unchanged ones and reports items deleted in BookStack
 * instead of deleting anything. A dry run reads and converts everything but writes nothing.
 */

const SYSTEM = "bookstack";
type Kind = "shelf" | "book" | "chapter" | "page" | "attachment" | "image";
type Count = { created: number; updated: number; unchanged: number; failed: number };
const zero = (): Count => ({ created: 0, updated: 0, unchanged: 0, failed: 0 });

export interface ImportReport {
  source: { url: string; preV23: boolean; features: BsFeatures };
  dryRun: boolean;
  counts: Record<"shelves" | "books" | "chapters" | "pages" | "images" | "attachments", Count>;
  warnings: Array<{ type: string; source?: string; message: string }>;
  unresolvedLinks: Array<{ page: string; href: string }>;
  missingInSource: Array<{ type: string; name: string; url: string }>;
  notes: string[];
  requests: number;
}

export interface ImportOptions {
  dryRun?: boolean;
  onProgress?: (p: { phase: string; done: number; total: number }) => Promise<void> | void;
}

const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const tagsOf = (tags: BsTag[] | undefined) =>
  (tags ?? []).map((t) => ({ name: t.name.slice(0, 60), value: (t.value ?? "").slice(0, 120) })).filter((t) => t.name);
const byPriority = <T extends { priority: number; id: number }>(a: T, b: T) => a.priority - b.priority || a.id - b.id;
const personName = (p: BsPage["created_by"]) => (p && typeof p === "object" ? (p.name ?? undefined) : undefined);

async function getRef(kind: Kind, externalId: string | number) {
  return db.externalRef.findUnique({
    where: { system_externalType_externalId: { system: SYSTEM, externalType: kind, externalId: String(externalId) } },
  });
}

/** Records (or updates) a source → IT Hub mapping. Audited like every write. */
async function putRef(
  kind: Kind,
  externalId: string | number,
  entity: { type: string; id: string },
  extra: { contentHash?: string; metadata?: object } = {},
) {
  const actor = systemActor("bookstackImport");
  await mutate(actor, async (tx) => {
    const key = { system: SYSTEM, externalType: kind, externalId: String(externalId) };
    await tx.externalRef.upsert({
      where: { system_externalType_externalId: key },
      create: { ...key, entityType: entity.type, entityId: entity.id, ...extra },
      update: { entityType: entity.type, entityId: entity.id, ...extra },
    });
    await audit(tx, {
      action: "import.bookstack.map",
      entityType: entity.type,
      entityId: entity.id,
      after: { source: `${kind}:${externalId}`, contentHash: extra.contentHash },
    });
  });
}

/** Text of a block (by bkmrk id) in a page's rendered html, for locating expanded includes. */
function sectionText(html: string | undefined, anchor: string | undefined): string | null {
  if (!html || !anchor) return null;
  const { document } = new JSDOM(`<!doctype html><body>${html}</body>`).window;
  const el = [...document.querySelectorAll("[id]")].find((e) => e.id === anchor);
  return el?.textContent ?? null;
}

/** Adds BookStack link attachments as a list at the end of the page (IT Hub attachments are files). */
function withLinkAttachments(doc: PMDoc, links: Array<{ name: string; url: string }>): PMDoc {
  if (!links.length) return doc;
  const items: PMNode[] = links.map((l) => ({
    type: "listItem",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: l.name, marks: [{ type: "link", attrs: { href: l.url } }] }],
      },
    ],
  }));
  return {
    ...doc,
    content: [
      ...doc.content,
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Linked files" }] },
      { type: "bulletList", content: items },
    ],
  };
}

export async function importFromBookStack(client: BookStackClient, opts: ImportOptions = {}): Promise<ImportReport> {
  const dryRun = !!opts.dryRun;
  const actor = systemActor("bookstackImport");
  const features = await client.features();
  const preV23 = !features.imageGallery;
  const report: ImportReport = {
    source: { url: client.baseUrl, preV23, features },
    dryRun,
    counts: { shelves: zero(), books: zero(), chapters: zero(), pages: zero(), images: zero(), attachments: zero() },
    warnings: [],
    unresolvedLinks: [],
    missingInSource: [],
    notes: [],
    requests: 0,
  };
  const warn = (type: string, message: string, source?: string) => report.warnings.push({ type, message, source });
  const progress = (phase: string, done: number, total: number) => opts.onProgress?.({ phase, done, total });

  // ── 1. Read the source tree (items' tags come from their detail calls). An item BookStack
  // sends in a shape the import can't read is skipped and named in the report; the rest goes on.
  await progress("Reading BookStack", 0, 1);
  const readable = async <T>(kind: keyof ImportReport["counts"], name: string, read: () => Promise<T>) => {
    try {
      return await read();
    } catch (err) {
      if (!(err instanceof BookStackDataError)) throw err;
      report.counts[kind].failed++;
      warn("source", `Skipped: ${err.problem}`, name);
      return null;
    }
  };
  const detailsOf = async <T extends { id: number; name: string }, D>(
    kind: keyof ImportReport["counts"],
    items: T[],
    read: (id: number) => Promise<D>,
  ) => (await Promise.all(items.map((x) => readable(kind, x.name, () => read(x.id))))).filter((d) => d !== null);
  const shelves = features.shelves
    ? await detailsOf("shelves", await client.list("shelves", BsShelf), (id) => client.shelf(id))
    : [];
  const books = await detailsOf("books", await client.list("books", BsBook), (id) => client.book(id));
  const chapters = await detailsOf("chapters", await client.list("chapters", BsChapter), (id) => client.chapter(id));
  const pageList = (await client.list("pages", BsPage)).filter((p) => !p.draft && !p.template);
  const pages: BsPage[] = [];
  for (const [i, p] of pageList.entries()) {
    const page = await readable("pages", p.name, () => client.page(p.id));
    if (page) pages.push(page);
    if (i % 20 === 0) await progress("Reading pages", i, pageList.length);
  }
  const attachments = features.attachments ? await client.list("attachments", BsAttachment) : [];
  const countKey = {
    shelves: "shelves",
    books: "books",
    chapters: "chapters",
    pages: "pages",
    attachments: "attachments",
  } as const;
  for (const s of client.skipped) {
    const kind = countKey[s.endpoint as keyof typeof countKey];
    if (kind) report.counts[kind].failed++;
    warn("source", `Skipped: ${s.problem}`, s.name ?? `${s.endpoint} #${s.id ?? "?"}`);
  }
  const bookById = new Map(books.map((b) => [b.id, b]));
  const pageById = new Map(pages.map((p) => [p.id, p]));

  // ── 2. Structure: shelves, books, chapters, page shells (so every link target exists).
  const newShelf = new Map<number, { id: string; slug: string }>();
  const newBook = new Map<number, { id: string; slug: string }>();
  const newChapter = new Map<number, { id: string; slug: string }>();
  const newPage = new Map<number, { id: string; slug: string; bookSlug: string }>();
  const fake = (kind: string, id: number, slug: string) => ({ id: `dry-run:${kind}:${id}`, slug });

  await progress("Creating shelves and books", 0, shelves.length + books.length);
  for (const s of shelves) {
    const ref = await getRef("shelf", s.id);
    let target = ref ? await db.shelf.findFirst({ where: { id: ref.entityId, deletedAt: null } }) : null;
    // The seed shelves come first: a BookStack shelf with the same name uses them (and their permissions).
    target ??= await db.shelf.findFirst({ where: { deletedAt: null, name: { equals: s.name, mode: "insensitive" } } });
    if (target) {
      newShelf.set(s.id, { id: target.id, slug: target.slug });
      report.counts.shelves.unchanged++;
      if (!dryRun && !ref) await putRef("shelf", s.id, { type: "SHELF", id: target.id });
      continue;
    }
    if (dryRun) {
      newShelf.set(s.id, fake("shelf", s.id, s.slug));
      report.counts.shelves.created++;
      continue;
    }
    const created = await createShelf(actor, { name: s.name, description: s.description?.slice(0, 2000) || undefined });
    await putRef("shelf", s.id, { type: "SHELF", id: created.id });
    if (s.tags?.length) await setTags(actor, { entity: { type: "SHELF", id: created.id }, tags: tagsOf(s.tags) });
    newShelf.set(s.id, { id: created.id, slug: created.slug });
    report.counts.shelves.created++;
  }

  const shelvesOfBook = (bookId: number) =>
    shelves.filter((s) => s.books?.some((b) => b.id === bookId)).map((s) => newShelf.get(s.id)!.id);

  for (const b of books) {
    const ref = await getRef("book", b.id);
    const existing = ref ? await db.book.findFirst({ where: { id: ref.entityId, deletedAt: null } }) : null;
    if (ref && !existing) {
      warn("book", `"${b.name}" was imported before but has since been deleted in IT Hub; skipped.`, `book:${b.id}`);
      continue;
    }
    const h = hash(b.name, b.description, b.tags);
    if (existing) {
      newBook.set(b.id, { id: existing.id, slug: existing.slug });
      if (ref!.contentHash === h) {
        report.counts.books.unchanged++;
      } else {
        report.counts.books.updated++;
        if (!dryRun) {
          const u = await updateBook(actor, {
            id: existing.id,
            name: b.name,
            description: b.description?.slice(0, 2000) || undefined,
          });
          await setTags(actor, { entity: { type: "BOOK", id: existing.id }, tags: tagsOf(b.tags) });
          await putRef("book", b.id, { type: "BOOK", id: existing.id }, { contentHash: h });
          newBook.set(b.id, { id: u.id, slug: u.slug });
        }
      }
      continue;
    }
    report.counts.books.created++;
    if (dryRun) {
      newBook.set(b.id, fake("book", b.id, b.slug));
      continue;
    }
    const created = await createBook(actor, {
      name: b.name,
      description: b.description?.slice(0, 2000) || undefined,
      shelfIds: shelvesOfBook(b.id),
    });
    await putRef("book", b.id, { type: "BOOK", id: created.id }, { contentHash: h });
    if (b.tags?.length) await setTags(actor, { entity: { type: "BOOK", id: created.id }, tags: tagsOf(b.tags) });
    newBook.set(b.id, { id: created.id, slug: created.slug });
  }
  // Shelf membership follows BookStack (books added to their shelves; nothing removed).
  if (!dryRun) {
    for (const s of shelves) {
      const shelf = newShelf.get(s.id)!;
      const want = (s.books ?? []).map((x) => newBook.get(x.id)?.id).filter((x): x is string => !!x);
      const current = (await db.shelfBook.findMany({ where: { shelfId: shelf.id }, select: { bookId: true } })).map(
        (r) => r.bookId,
      );
      const merged = [...new Set([...current, ...want])];
      if (merged.length !== current.length) await setShelfBooks(actor, { shelfId: shelf.id, bookIds: merged });
    }
  }

  for (const c of chapters.sort(byPriority)) {
    const book = newBook.get(c.book_id);
    if (!book) continue;
    const ref = await getRef("chapter", c.id);
    const existing = ref ? await db.chapter.findFirst({ where: { id: ref.entityId, deletedAt: null } }) : null;
    if (ref && !existing) {
      warn("chapter", `"${c.name}" was deleted in IT Hub after an earlier import; skipped.`, `chapter:${c.id}`);
      continue;
    }
    const h = hash(c.name, c.description, c.tags);
    if (existing) {
      newChapter.set(c.id, { id: existing.id, slug: existing.slug });
      if (ref!.contentHash === h) report.counts.chapters.unchanged++;
      else {
        report.counts.chapters.updated++;
        if (!dryRun) {
          const u = await updateChapter(actor, {
            id: existing.id,
            name: c.name,
            description: c.description?.slice(0, 2000) || undefined,
          });
          await setTags(actor, { entity: { type: "CHAPTER", id: existing.id }, tags: tagsOf(c.tags) });
          await putRef("chapter", c.id, { type: "CHAPTER", id: existing.id }, { contentHash: h });
          newChapter.set(c.id, { id: u.id, slug: u.slug });
        }
      }
      continue;
    }
    report.counts.chapters.created++;
    if (dryRun) {
      newChapter.set(c.id, fake("chapter", c.id, c.slug));
      continue;
    }
    const created = await createChapter(actor, {
      bookId: book.id,
      name: c.name,
      description: c.description?.slice(0, 2000) || undefined,
    });
    await putRef("chapter", c.id, { type: "CHAPTER", id: created.id }, { contentHash: h });
    if (c.tags?.length) await setTags(actor, { entity: { type: "CHAPTER", id: created.id }, tags: tagsOf(c.tags) });
    newChapter.set(c.id, { id: created.id, slug: created.slug });
  }

  const pageRefs = new Map<number, Awaited<ReturnType<typeof getRef>>>();
  for (const p of [...pages].sort(byPriority)) {
    const book = newBook.get(p.book_id);
    if (!book) continue;
    const chapter = p.chapter_id ? newChapter.get(p.chapter_id) : undefined;
    const ref = await getRef("page", p.id);
    pageRefs.set(p.id, ref);
    const existing = ref
      ? await db.page.findFirst({
          where: { id: ref.entityId },
          select: { id: true, slug: true, deletedAt: true, bookId: true, book: { select: { slug: true } } },
        })
      : null;
    if (ref && (!existing || existing.deletedAt)) {
      warn("page", `"${p.name}" was deleted in IT Hub after an earlier import; skipped.`, `page:${p.id}`);
      continue;
    }
    if (existing) {
      if (!dryRun && existing.bookId !== book.id) {
        await movePage(actor, { id: existing.id, toBookId: book.id, toChapterId: chapter?.id ?? null });
        const moved = await db.page.findUniqueOrThrow({ where: { id: existing.id }, select: { slug: true } });
        newPage.set(p.id, { id: existing.id, slug: moved.slug, bookSlug: book.slug });
      } else {
        newPage.set(p.id, { id: existing.id, slug: existing.slug, bookSlug: existing.book.slug });
      }
      continue;
    }
    if (dryRun) {
      newPage.set(p.id, { ...fake("page", p.id, p.slug), bookSlug: book.slug });
      continue;
    }
    const created = await createPage(actor, {
      bookId: book.id,
      chapterId: chapter?.id ?? null,
      title: p.name.slice(0, 200),
    });
    await putRef("page", p.id, { type: "PAGE", id: created.id }); // no content hash yet: filled below
    newPage.set(p.id, { id: created.id, slug: created.slug, bookSlug: book.slug });
  }

  // ── 3. Links: BookStack paths → IT Hub URLs (with page id and anchor for page links).
  const bookBySlug = new Map(books.map((b) => [b.slug, b]));
  const pageBySlug = new Map(pages.map((p) => [`${bookById.get(p.book_id)?.slug}/${p.slug}`, p]));
  const chapterBySlug = new Map(chapters.map((c) => [`${bookById.get(c.book_id)?.slug}/${c.slug}`, c]));
  const shelfBySlug = new Map(shelves.map((s) => [s.slug, s]));
  const toPage = (p: BsPage | undefined, anchor?: string): LinkTarget | null => {
    const n = p && newPage.get(p.id);
    return n ? { href: pageUrl(n.bookSlug, n.slug, anchor), pageId: n.id, anchor } : null;
  };
  const resolveLink = (path: string, anchor: string | undefined): LinkTarget | null => {
    let m = /^\/link\/(\d+)\/?$/.exec(path);
    if (m) return toPage(pageById.get(Number(m[1])), anchor);
    m = /^\/books\/([^/]+)\/page\/([^/]+)(?:\/.*)?$/.exec(path);
    if (m) return toPage(pageBySlug.get(`${m[1]}/${m[2]}`), anchor);
    m = /^\/books\/([^/]+)\/chapter\/([^/]+)(?:\/.*)?$/.exec(path);
    if (m) {
      const c = chapterBySlug.get(`${m[1]}/${m[2]}`);
      const n = c && newChapter.get(c.id);
      const b = c && newBook.get(c.book_id);
      return n && b ? { href: chapterUrl(b.slug, n.slug) } : null;
    }
    m = /^\/books\/([^/]+)\/?$/.exec(path);
    if (m) {
      const n = bookBySlug.get(m[1]!) && newBook.get(bookBySlug.get(m[1]!)!.id);
      return n ? { href: bookUrl(n.slug) } : null;
    }
    m = /^\/shelves\/([^/]+)\/?$/.exec(path);
    if (m) {
      const n = shelfBySlug.get(m[1]!) && newShelf.get(shelfBySlug.get(m[1]!)!.id);
      return n ? { href: shelfUrl(n.slug) } : null;
    }
    return null;
  };

  // ── 4. Page content: convert, store images and files, publish as a new revision when changed.
  const attachmentsByPage = new Map<number, typeof attachments>();
  for (const a of attachments)
    attachmentsByPage.set(a.uploaded_to, [...(attachmentsByPage.get(a.uploaded_to) ?? []), a]);
  let done = 0;
  for (const p of pages) {
    await progress("Importing pages", done++, pages.length);
    const target = newPage.get(p.id);
    if (!target) continue;
    const label = `${bookById.get(p.book_id)?.name ?? "?"} › ${p.name}`;
    const links = (attachmentsByPage.get(p.id) ?? []).filter((a) => a.external);
    const files = (attachmentsByPage.get(p.id) ?? []).filter((a) => !a.external);
    const linkTargets: Array<{ name: string; url: string }> = [];
    for (const l of links) {
      const detail = await client.attachment(l.id);
      if (detail.content) linkTargets.push({ name: l.name, url: detail.content });
    }
    const contentHash = hash(
      p.name,
      p.updated_at,
      p.html,
      p.markdown,
      linkTargets,
      files.map((f) => f.id),
    );
    const ref = pageRefs.get(p.id);
    const wasImported = !!ref?.contentHash;
    if (ref?.contentHash === contentHash) {
      report.counts.pages.unchanged++;
      continue;
    }
    try {
      const exportHtml = await client.pageExportHtml(p.id);
      const converted = convertBookStackPage(exportHtml, p.markdown, {
        baseUrl: client.baseUrl,
        resolveLink,
        resolveInclude: (id) => newPage.get(id)?.id ?? null,
        includeSourceText: (id, anchor) => sectionText(pageById.get(id)?.html, anchor),
      });
      converted.warnings.forEach((w) => warn("content", w, label));
      converted.unresolvedLinks.forEach((href) => report.unresolvedLinks.push({ page: label, href }));
      let doc = withLinkAttachments(converted.doc, linkTargets);

      if (dryRun) {
        report.counts.images.created += converted.images.length;
        report.counts.attachments.created += files.length;
        report.counts.pages[wasImported ? "updated" : "created"]++;
        continue;
      }
      // Images: reuse an identical file already on the page (re-runs), else store and scan.
      const urls = new Map<string, string>();
      for (const img of converted.images) {
        const sha = createHash("sha256").update(img.data).digest("hex");
        const same = await db.attachment.findFirst({
          where: { pageId: target.id, sha256: sha, deletedAt: null },
          select: { id: true },
        });
        if (same) {
          urls.set(img.placeholder, `/api/files/${same.id}`);
          report.counts.images.unchanged++;
          continue;
        }
        try {
          const up = await uploadAttachment(actor, {
            pageId: target.id,
            file: new File([new Uint8Array(img.data)], img.filename, { type: img.contentType }),
          });
          urls.set(img.placeholder, up.url);
          report.counts.images.created++;
        } catch (err) {
          report.counts.images.failed++;
          warn("image", `An image couldn't be stored: ${(err as Error).message}`, label);
        }
      }
      doc = replaceImagePlaceholders(doc, urls);

      for (const f of files) {
        if (await getRef("attachment", f.id)) {
          report.counts.attachments.unchanged++;
          continue;
        }
        try {
          const detail = await client.attachment(f.id);
          const name =
            f.extension && !f.name.toLowerCase().endsWith(`.${f.extension}`) ? `${f.name}.${f.extension}` : f.name;
          const up = await uploadAttachment(actor, {
            pageId: target.id,
            file: new File([Buffer.from(detail.content ?? "", "base64")], name),
          });
          await putRef("attachment", f.id, { type: "ATTACHMENT", id: up.id });
          report.counts.attachments.created++;
        } catch (err) {
          report.counts.attachments.failed++;
          warn("attachment", `"${f.name}" couldn't be imported: ${(err as Error).message}`, label);
        }
      }

      const by = personName(p.updated_by) ?? personName(p.created_by);
      await savePage(actor, {
        pageId: target.id,
        title: p.name.slice(0, 200),
        content: doc,
        editorMode: p.markdown ? "MARKDOWN" : "WYSIWYG",
        summary: `Imported from BookStack${by ? ` (last edited by ${by}` : ""}${p.updated_at ? `${by ? "," : " ("} ${p.updated_at.slice(0, 10)})` : by ? ")" : ""}`,
        submit: false,
      });
      if (p.tags?.length || wasImported)
        await setTags(actor, { entity: { type: "PAGE", id: target.id }, tags: tagsOf(p.tags) });
      await putRef(
        "page",
        p.id,
        { type: "PAGE", id: target.id },
        {
          contentHash,
          metadata: {
            createdBy: personName(p.created_by) ?? null,
            updatedBy: by ?? null,
            createdAt: p.created_at ?? null,
            updatedAt: p.updated_at ?? null,
            editor: p.markdown ? "markdown" : "wysiwyg",
          },
        },
      );
      report.counts.pages[wasImported ? "updated" : "created"]++;
    } catch (err) {
      report.counts.pages.failed++;
      logger.error({ err, bookstackPageId: p.id }, "bookstack page import failed");
      warn("page", `Import failed: ${(err as Error).message}`, label);
    }
  }

  // ── 5. Order within each book follows BookStack's priorities.
  if (!dryRun) {
    for (const b of books) {
      const book = newBook.get(b.id);
      if (!book) continue;
      const top = [
        ...chapters
          .filter((c) => c.book_id === b.id)
          .map((c) => ({ kind: "chapter" as const, id: c.id, priority: c.priority })),
        ...pages
          .filter((p) => p.book_id === b.id && !p.chapter_id)
          .map((p) => ({ kind: "page" as const, id: p.id, priority: p.priority })),
      ].sort(byPriority);
      const items: Array<{ type: "CHAPTER" | "PAGE"; id: string; chapterId: string | null }> = [];
      for (const t of top) {
        if (t.kind === "page") {
          const n = newPage.get(t.id);
          if (n) items.push({ type: "PAGE", id: n.id, chapterId: null });
          continue;
        }
        const c = newChapter.get(t.id);
        if (!c) continue;
        items.push({ type: "CHAPTER", id: c.id, chapterId: null });
        for (const p of pages.filter((x) => x.chapter_id === t.id).sort(byPriority)) {
          const n = newPage.get(p.id);
          if (n) items.push({ type: "PAGE", id: n.id, chapterId: c.id });
        }
      }
      if (items.length) {
        try {
          await reorderBook(actor, { bookId: book.id, items });
        } catch (err) {
          warn("order", `Couldn't apply BookStack's order: ${(err as Error).message}`, b.name);
        }
      }
    }
  }

  // ── 6. Items imported before that are gone from BookStack: reported, never deleted.
  const seen: Record<string, Set<string>> = {
    shelf: new Set(shelves.map((s) => String(s.id))),
    book: new Set(books.map((b) => String(b.id))),
    chapter: new Set(chapters.map((c) => String(c.id))),
    page: new Set(pages.map((p) => String(p.id))),
  };
  const refs = await db.externalRef.findMany({ where: { system: SYSTEM, externalType: { in: Object.keys(seen) } } });
  for (const r of refs.filter((x) => !seen[x.externalType]!.has(x.externalId))) {
    const name =
      r.externalType === "page"
        ? await db.page.findUnique({
            where: { id: r.entityId },
            select: { title: true, slug: true, book: { select: { slug: true } } },
          })
        : null;
    report.missingInSource.push({
      type: r.externalType,
      name: name?.title ?? r.entityId,
      url: name ? pageUrl(name.book.slug, name.slug) : "",
    });
  }

  if (preV23) {
    report.notes.push(
      "BookStack before v23 doesn't expose item permissions through its API: imported books start from their shelf's permissions here. Review restricted content after the import.",
      "BookStack before v23 returns pages with includes already expanded. Includes in Markdown pages were restored; includes in WYSIWYG pages were imported as copies of the included text.",
    );
  }
  report.requests = client.requests;
  await progress("Done", pages.length, pages.length);
  return report;
}
