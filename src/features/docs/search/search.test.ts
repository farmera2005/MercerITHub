import { describe, expect, it } from "vitest";
import { hasCriteria, parseSearch, SearchInput } from "./parse";
import { buildSearchSql, HIT_END, HIT_START, snippetSegments, type SearchSqlInput } from "./sql";

const parse = (q: string, extra: Partial<SearchInput> = {}) => parseSearch(SearchInput.parse({ q, ...extra }));

describe("parseSearch", () => {
  it("pulls inline operators out of the text", () => {
    const p = parse('restart compuweigh type:page book:Scale-House tag:"site=Celina West" after:2026-01-31');
    expect(p.text).toBe("restart compuweigh");
    expect(p.filters).toEqual({
      types: ["page"],
      bookSlugs: ["scale-house"],
      shelfSlugs: [],
      tags: [{ name: "site", value: "Celina West" }],
      updatedAfter: "2026-01-31",
    });
  });

  it("merges URL filters with operators and accepts plurals", () => {
    const p = parse("vpn type:chapters tag:system", { type: "book", shelf: "network", tag: "site=Celina" });
    expect(p.filters.types.sort()).toEqual(["book", "chapter"]);
    expect(p.filters.shelfSlugs).toEqual(["network"]);
    expect(p.filters.tags).toEqual([{ name: "site", value: "Celina" }, { name: "system" }]);
  });

  it("leaves things that only look like operators in the text", () => {
    expect(parse("type:widget after:yesterday error").text).toBe("type:widget after:yesterday error");
    expect(parse('"exact phrase" -excluded OR other').text).toBe('"exact phrase" -excluded OR other');
  });

  it("needs text or a filter", () => {
    expect(hasCriteria(parse("   "))).toBe(false);
    expect(hasCriteria(parse("tag:system"))).toBe(true);
    expect(hasCriteria(parse("", { type: "page" }))).toBe(false); // a type alone would list everything
  });
});

describe("buildSearchSql", () => {
  const base: SearchSqlInput = {
    text: "printer",
    principalKeys: ["role:AGENT", "role:REQUESTER"],
    types: [],
    bookIds: [],
    shelfIds: [],
    tags: [],
    limit: 20,
    offset: 0,
  };
  const build = (over: Partial<SearchSqlInput> = {}) => buildSearchSql({ ...base, ...over });
  const flat = (s: string) => s.replace(/\s+/g, " ");

  it("filters every entity type by resolved_permissions for the actor's principals", () => {
    const q = build();
    const text = flat(q.sql);
    expect(text.match(/FROM resolved_permissions rp/g)).toHaveLength(3);
    expect(text).toContain("rp.principal_key = ANY(");
    expect(text).toContain("rp.can_view");
    expect(q.values.filter((v) => Array.isArray(v) && v.includes("role:AGENT"))).toHaveLength(3);
    // Only live content.
    expect(text).toContain("p.deleted_at IS NULL");
    expect(text).toContain("p.published_revision_id IS NOT NULL");
  });

  it("passes the query text as a parameter, never inline", () => {
    const q = build({ text: "x'); DROP TABLE pages; --" });
    expect(q.sql).not.toContain("DROP TABLE");
    expect(q.values).toContain("x'); DROP TABLE pages; --");
  });

  it("includes only the requested types", () => {
    const text = flat(build({ types: ["chapter"] }).sql);
    expect(text).toContain("FROM chapters c");
    expect(text).not.toContain("FROM pages p");
    expect(text).not.toContain("FROM books bk");
  });

  it("adds book, shelf, date and tag conditions (tags also match ancestors)", () => {
    const q = build({
      types: ["page"],
      bookIds: ["b1"],
      shelfIds: ["s1"],
      updatedAfter: "2026-01-01",
      tags: [{ name: "site", value: "Celina" }, { name: "system" }],
    });
    const text = flat(q.sql);
    expect(text).toContain("p.book_id = ANY(");
    expect(text).toContain("sb.shelf_id = ANY(");
    expect(text).toContain("p.published_at >=");
    expect(text.match(/FROM taggings tg/g)).toHaveLength(2);
    expect(text).toContain("tg.page_id = p.id OR tg.chapter_id = p.chapter_id OR tg.book_id = p.book_id");
    expect(text.match(/lower\(t\.value\)/g)).toHaveLength(1); // only the tag with a value
    expect(q.values).toEqual(expect.arrayContaining([["b1"], ["s1"], "2026-01-01", "site", "Celina", "system"]));
  });

  it("ranks by block then title, and headlines only the returned rows", () => {
    const text = flat(build().sql);
    expect(text).toContain("ts_rank_cd(b.tsv, q.query)");
    expect(text).toContain("b.tsv @@ q.query AND b.page_id IN (SELECT id FROM cand)");
    expect(text).toContain("pg.title_tsv @@ q.query");
    expect(text.indexOf("LIMIT")).toBeLessThan(text.indexOf("ts_headline"));
  });

  it("without text, lists by recency and skips headlines", () => {
    const text = flat(build({ text: "", tags: [{ name: "system" }] }).sql);
    expect(text).not.toContain("ts_headline");
    expect(text).not.toContain("b.tsv @@");
  });
});

describe("snippetSegments", () => {
  it("splits highlights and keeps text as text", () => {
    expect(snippetSegments(`Paste <b>${HIT_START}restart${HIT_END}</b> now`)).toEqual([
      { text: "Paste <b>", hit: false },
      { text: "restart", hit: true },
      { text: "</b> now", hit: false },
    ]);
  });

  it("restores angle brackets that were hidden from the parser", () => {
    expect(snippetSegments(`ping \u0003hostname\u0004`)).toEqual([{ text: "ping <hostname>", hit: false }]);
  });
});
