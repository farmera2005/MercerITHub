import "server-only";
import { z } from "zod";
import { logger } from "@/server/logger";

/**
 * BookStack REST API client for the import (PLAN.md §5.7). Works with pre-v23 versions:
 * - Auth: "Authorization: Token <id>:<secret>" (a token of a user with "Access system API").
 * - Listing endpoints page with count/offset (max 500 per request).
 * - Rate limited client-side (BookStack's default is 180 requests a minute) and backs off on 429.
 * - Features are detected by probing endpoints, since older versions lack some of them.
 */

export interface BookStackConfig {
  baseUrl: string;
  tokenId: string;
  tokenSecret: string;
  /** Requests per minute to stay under (default 150). */
  perMinute?: number;
  fetchImpl?: typeof fetch;
}

/*
 * BookStack leaves fields empty (null) more often than its docs say: a page whose author's
 * account was deleted has created_by/updated_by/owned_by null, older rows have null timestamps
 * and priorities. Only what the import can't do without (ids, names, slugs) is required.
 */
const Timestamp = z
  .string()
  .nullish()
  .transform((v) => v ?? undefined);
const Priority = z
  .number()
  .nullish()
  .transform((v) => v ?? 0);
/** A user: an id in listings, { id, name, slug } in detail calls, null once the user is deleted. */
const Person = z.union([z.number(), z.object({ name: z.string().nullish() })]).nullish();

const Tag = z.object({
  name: z.string(),
  value: z
    .string()
    .nullish()
    .transform((v) => v ?? ""),
});
export type BsTag = z.output<typeof Tag>;

export const BsShelf = z.object({
  id: z.number(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullish(),
  tags: z.array(Tag).optional(),
  books: z.array(z.object({ id: z.number() })).optional(),
});
export const BsBook = z.object({
  id: z.number(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullish(),
  tags: z.array(Tag).optional(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export const BsChapter = z.object({
  id: z.number(),
  book_id: z.number(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullish(),
  priority: Priority,
  tags: z.array(Tag).optional(),
});
export const BsPage = z.object({
  id: z.number(),
  book_id: z.number(),
  chapter_id: z
    .number()
    .nullish()
    .transform((v) => v || null),
  name: z.string(),
  slug: z.string(),
  priority: Priority,
  draft: z.boolean().nullish(),
  template: z.boolean().nullish(),
  html: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  markdown: z.string().nullish(),
  tags: z.array(Tag).optional(),
  created_at: Timestamp,
  updated_at: Timestamp,
  created_by: Person,
  updated_by: Person,
  owned_by: Person,
});
export const BsAttachment = z.object({
  id: z.number(),
  name: z.string(),
  extension: z.string().nullish(),
  uploaded_to: z.number(),
  external: z.coerce.boolean(), // 0/1 in some versions
  content: z.string().optional(), // base64 for files, the URL for links (read endpoint)
});
export type BsShelf = z.output<typeof BsShelf>;
export type BsBook = z.output<typeof BsBook>;
export type BsChapter = z.output<typeof BsChapter>;
export type BsPage = z.output<typeof BsPage>;
export type BsAttachment = z.output<typeof BsAttachment>;

export interface BsFeatures {
  shelves: boolean;
  attachments: boolean;
  imageGallery: boolean;
  exportHtml: boolean;
}

export class BookStackError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "BookStackError";
  }
}

/** BookStack answered, but an item isn't shaped as expected. The import skips it and says so. */
export class BookStackDataError extends BookStackError {
  constructor(
    readonly path: string,
    readonly problem: string,
  ) {
    super(`BookStack's ${path} has unexpected data: ${problem}`);
    this.name = "BookStackDataError";
  }
}

/** "created_by: expected a number or an object, got null" rather than zod's JSON. */
export function describeIssues(err: z.ZodError): string {
  return err.issues
    .slice(0, 3)
    .map((i) => {
      const where = i.path.join(".") || "item";
      if (i.code === "invalid_union") {
        const first = i.errors.flat()[0]?.message ?? "";
        const received = first.match(/received (\w+)/)?.[1];
        return `${where}: not a value the import understands${received ? ` (got ${received})` : ""}`;
      }
      return `${where}: ${i.message.replace(/^Invalid input: /, "")}`;
    })
    .join("; ");
}

/** An item a listing returned that couldn't be read: skipped, and named in the import report. */
export interface SkippedItem {
  endpoint: string;
  id?: number;
  name?: string;
  problem: string;
}

export class BookStackClient {
  private readonly base: string;
  private readonly auth: string;
  private readonly minGapMs: number;
  private readonly fetchImpl: typeof fetch;
  private nextAt = 0;
  requests = 0;
  /** Listing items that couldn't be read (see list()). */
  readonly skipped: SkippedItem[] = [];

  constructor(cfg: BookStackConfig) {
    this.base = cfg.baseUrl.replace(/\/+$/, "");
    this.auth = `Token ${cfg.tokenId}:${cfg.tokenSecret}`;
    this.minGapMs = 60_000 / (cfg.perMinute ?? 150);
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  get baseUrl() {
    return this.base;
  }

  private async throttle() {
    const now = Date.now();
    const wait = this.nextAt - now;
    this.nextAt = Math.max(now, this.nextAt) + this.minGapMs;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  /** GET with rate limiting and retries (429 honours Retry-After; 5xx/network back off). */
  async request(path: string, opts: { accept?: string; allow404?: boolean } = {}): Promise<Response | null> {
    for (let attempt = 1; ; attempt++) {
      await this.throttle();
      this.requests++;
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.base}${path}`, {
          headers: { authorization: this.auth, accept: opts.accept ?? "application/json" },
          signal: AbortSignal.timeout(60_000),
          redirect: "manual",
        });
      } catch (err) {
        if (attempt >= 4) throw new BookStackError(`Can't reach BookStack: ${(err as Error).message}`);
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        continue;
      }
      if (res.status === 404 && opts.allow404) return null;
      if (res.status === 429 && attempt < 6) {
        const retry = Number(res.headers.get("retry-after") ?? "") || 5 * attempt;
        logger.warn({ retry }, "bookstack rate limit; waiting");
        await new Promise((r) => setTimeout(r, retry * 1000));
        continue;
      }
      if (res.status >= 500 && attempt < 4) {
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        throw new BookStackError(
          "BookStack refused the API token (check the token and the role's API access).",
          res.status,
        );
      }
      if (res.status >= 300 && res.status < 400) {
        throw new BookStackError(
          "BookStack redirected the API call; check the base URL (including http/https).",
          res.status,
        );
      }
      if (!res.ok) throw new BookStackError(`BookStack returned ${res.status} for ${path.split("?")[0]}.`, res.status);
      return res;
    }
  }

  async json<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T>> {
    const res = (await this.request(path))!;
    const parsed = schema.safeParse(await res.json());
    if (!parsed.success) throw new BookStackDataError(path.split("?")[0]!, describeIssues(parsed.error));
    return parsed.data;
  }

  /** Every item of a listing endpoint, 500 at a time. */
  async list<T extends z.ZodType>(endpoint: string, schema: T, filter: Record<string, string | number> = {}) {
    const out: Array<z.output<T>> = [];
    const extra = Object.entries(filter)
      .map(([k, v]) => `&filter[${encodeURIComponent(k)}]=${encodeURIComponent(String(v))}`)
      .join("");
    // Items are checked one by one, so one odd item doesn't stop the whole import.
    const Item = z.object({ id: z.number().optional(), name: z.string().nullish() }).loose();
    for (let offset = 0, seen = 0; ; offset += 500) {
      const page = await this.json(
        `/api/${endpoint}?count=500&offset=${offset}&sort=+id${extra}`,
        z.object({ data: z.array(z.unknown()), total: z.number() }),
      );
      for (const raw of page.data) {
        const parsed = schema.safeParse(raw);
        if (parsed.success) out.push(parsed.data);
        else {
          const item = Item.safeParse(raw);
          this.skipped.push({
            endpoint,
            id: item.success ? item.data.id : undefined,
            name: item.success ? (item.data.name ?? undefined) : undefined,
            problem: describeIssues(parsed.error),
          });
        }
      }
      seen += page.data.length;
      if (page.data.length < 500 || seen >= page.total) return out;
    }
  }

  /** Which endpoints this BookStack has (older versions lack some). */
  async features(): Promise<BsFeatures> {
    const probe = async (path: string) => (await this.request(path, { allow404: true })) !== null;
    const [books, shelves, attachments, imageGallery] = await Promise.all([
      probe("/api/books?count=1"),
      probe("/api/shelves?count=1"),
      probe("/api/attachments?count=1"),
      probe("/api/image-gallery?count=1"),
    ]);
    if (!books) throw new BookStackError("This BookStack has no books API; it's too old to import from.");
    return { shelves, attachments, imageGallery, exportHtml: true };
  }

  shelf(id: number) {
    return this.json(`/api/shelves/${id}`, BsShelf);
  }
  book(id: number) {
    return this.json(`/api/books/${id}`, BsBook);
  }
  chapter(id: number) {
    return this.json(`/api/chapters/${id}`, BsChapter);
  }
  page(id: number) {
    return this.json(`/api/pages/${id}`, BsPage);
  }
  attachment(id: number) {
    return this.json(`/api/attachments/${id}`, BsAttachment);
  }

  /** The page as a standalone HTML document with images embedded as data URIs (works pre-v23). */
  async pageExportHtml(id: number): Promise<string> {
    const res = (await this.request(`/api/pages/${id}/export/html`, { accept: "text/html" }))!;
    return res.text();
  }
}
