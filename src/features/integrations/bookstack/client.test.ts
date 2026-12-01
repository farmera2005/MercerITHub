import { describe, expect, it, vi } from "vitest";
import { BookStackClient, BookStackDataError, BookStackError, BsBook, BsPage } from "./client";

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; auth: string | null }> = [];
  const impl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    return handler(url, init ?? {});
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const book = (id: number) => ({ id, name: `Book ${id}`, slug: `book-${id}` });

describe("BookStackClient", () => {
  it("sends the token, and pages through listings 500 at a time", async () => {
    const { impl, calls } = fakeFetch((url) => {
      const offset = Number(new URL(url).searchParams.get("offset"));
      const data = Array.from({ length: offset === 0 ? 500 : 3 }, (_, i) => book(offset + i + 1));
      return json({ data, total: 503 });
    });
    const c = new BookStackClient({
      baseUrl: "https://bs.example.com/",
      tokenId: "id",
      tokenSecret: "secret",
      perMinute: 60_000,
      fetchImpl: impl,
    });
    const books = await c.list("books", BsBook, { name: "x y" });
    expect(books).toHaveLength(503);
    expect(calls.map((x) => x.url)).toEqual([
      "https://bs.example.com/api/books?count=500&offset=0&sort=+id&filter[name]=x%20y",
      "https://bs.example.com/api/books?count=500&offset=500&sort=+id&filter[name]=x%20y",
    ]);
    expect(calls[0]!.auth).toBe("Token id:secret");
  });

  it("waits and retries on 429 (Retry-After)", async () => {
    vi.useFakeTimers();
    let n = 0;
    const { impl } = fakeFetch(() => (n++ === 0 ? json({}, 429, { "retry-after": "2" }) : json(book(1))));
    const c = new BookStackClient({
      baseUrl: "https://bs",
      tokenId: "i",
      tokenSecret: "s",
      perMinute: 60_000,
      fetchImpl: impl,
    });
    const p = c.book(1);
    await vi.advanceTimersByTimeAsync(2100);
    await expect(p).resolves.toMatchObject({ id: 1 });
    expect(n).toBe(2);
    vi.useRealTimers();
  });

  it("spaces requests to stay under the rate limit", async () => {
    vi.useFakeTimers();
    const { impl, calls } = fakeFetch(() => json(book(1)));
    const c = new BookStackClient({
      baseUrl: "https://bs",
      tokenId: "i",
      tokenSecret: "s",
      perMinute: 60,
      fetchImpl: impl,
    });
    const all = Promise.all([c.book(1), c.book(2), c.book(3)]);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    await all;
    expect(calls).toHaveLength(3);
    vi.useRealTimers();
  });

  it("explains auth failures and wrong base URLs", async () => {
    const denied = new BookStackClient({
      baseUrl: "https://bs",
      tokenId: "i",
      tokenSecret: "s",
      perMinute: 60_000,
      fetchImpl: fakeFetch(() => json({}, 401)).impl,
    });
    await expect(denied.book(1)).rejects.toThrow(/refused the API token/);
    const redirected = new BookStackClient({
      baseUrl: "http://bs",
      tokenId: "i",
      tokenSecret: "s",
      perMinute: 60_000,
      fetchImpl: fakeFetch(() => new Response(null, { status: 302, headers: { location: "https://bs/login" } })).impl,
    });
    await expect(redirected.book(1)).rejects.toBeInstanceOf(BookStackError);
  });

  it("detects which endpoints exist (pre-v23 has no image gallery API)", async () => {
    const { impl } = fakeFetch((url) => (url.includes("image-gallery") ? json({}, 404) : json({ data: [], total: 0 })));
    const c = new BookStackClient({
      baseUrl: "https://bs",
      tokenId: "i",
      tokenSecret: "s",
      perMinute: 60_000,
      fetchImpl: impl,
    });
    expect(await c.features()).toEqual({ shelves: true, attachments: true, imageGallery: false, exportHtml: true });
  });

  describe("data BookStack leaves empty", () => {
    const client = (handler: (url: string) => Response) =>
      new BookStackClient({
        baseUrl: "https://bs",
        tokenId: "i",
        tokenSecret: "s",
        perMinute: 60_000,
        fetchImpl: fakeFetch(handler).impl,
      });
    // What BookStack sends for a page whose author's account was later deleted.
    const orphanPage = {
      id: 7,
      book_id: 1,
      chapter_id: 0,
      name: "Old VPN notes",
      slug: "old-vpn-notes",
      priority: null,
      draft: false,
      template: false,
      html: "<p>Hi</p>",
      created_at: null,
      updated_at: "2021-03-04T10:00:00.000000Z",
      created_by: null,
      updated_by: null,
      owned_by: null,
    };

    it("reads a page whose author was deleted (created_by and updated_by null)", async () => {
      const c = client(() => json(orphanPage));
      const p = await c.page(7);
      expect(p).toMatchObject({ id: 7, created_by: null, updated_by: null, priority: 0, chapter_id: null });
      expect(p.created_at).toBeUndefined();
      expect(BsPage.parse({ ...orphanPage, created_by: 3, updated_by: { id: 3, name: "Kim" } }).updated_by).toEqual({
        name: "Kim",
      });
    });

    it("skips a listing item it can't read, names it, and keeps the rest", async () => {
      const c = client(() =>
        json({ data: [orphanPage, { id: 8, name: "Broken page", slug: null }, { ...orphanPage, id: 9 }], total: 3 }),
      );
      const pages = await c.list("pages", BsPage);
      expect(pages.map((p) => p.id)).toEqual([7, 9]);
      expect(c.skipped).toEqual([
        { endpoint: "pages", id: 8, name: "Broken page", problem: expect.stringMatching(/^book_id: /) },
      ]);
    });

    it("explains an unreadable item in words, not zod's JSON", async () => {
      const c = client(() => json({ ...orphanPage, created_by: "someone" }));
      const err = await c.page(7).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BookStackDataError);
      expect((err as Error).message).toBe(
        "BookStack's /api/pages/7 has unexpected data: created_by: not a value the import understands (got string)",
      );
    });
  });
});
