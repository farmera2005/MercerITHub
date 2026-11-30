import { z } from "zod";

/**
 * Search input: free text (Postgres websearch syntax: "quoted phrases", OR, -exclude) plus
 * filters, from the URL or typed inline as operators:
 *   type:page|chapter|book   book:<slug>   shelf:<slug>   after:2026-01-31
 *   tag:name   tag:name=value   tag:"site=Celina West"
 * Shared by the results page, quick search and the API.
 */

export const SEARCH_TYPES = ["page", "chapter", "book"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

const slug = z.string().trim().min(1).max(200);
export const SearchFilters = z.object({
  types: z.array(z.enum(SEARCH_TYPES)).max(3).default([]),
  bookSlugs: z.array(slug).max(20).default([]),
  shelfSlugs: z.array(slug).max(20).default([]),
  tags: z
    .array(z.object({ name: z.string().trim().min(1).max(60), value: z.string().trim().max(120).optional() }))
    .max(10)
    .default([]),
  updatedAfter: z.iso.date().optional(),
});
export type SearchFilters = z.output<typeof SearchFilters>;

export const SearchInput = z.object({
  q: z.string().max(500).default(""),
  type: z.enum(SEARCH_TYPES).optional(),
  book: slug.optional(),
  shelf: slug.optional(),
  tag: z.string().max(200).optional(),
  after: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).max(50).default(1),
});
export type SearchInput = z.input<typeof SearchInput>;

export interface ParsedSearch {
  /** What goes to websearch_to_tsquery (operators removed). */
  text: string;
  filters: SearchFilters;
}

// key:value, key:"quoted value"
const OPERATOR = /(?:^|\s)(type|book|shelf|tag|after):(?:"([^"]*)"|(\S+))/gi;

export function parseTag(raw: string): { name: string; value?: string } | null {
  const [name, ...rest] = raw.split("=");
  const n = name?.trim();
  if (!n) return null;
  const v = rest.join("=").trim();
  return v ? { name: n, value: v } : { name: n };
}

/** Splits operators out of the text and merges them with the URL filters. */
export function parseSearch(input: z.output<typeof SearchInput>): ParsedSearch {
  const types = new Set<SearchType>(input.type ? [input.type] : []);
  const books = new Set<string>(input.book ? [input.book] : []);
  const shelves = new Set<string>(input.shelf ? [input.shelf] : []);
  const tags: SearchFilters["tags"] = [];
  let after = input.after;
  if (input.tag) {
    const t = parseTag(input.tag);
    if (t) tags.push(t);
  }
  const text = input.q
    .replace(OPERATOR, (whole, key: string, quoted: string | undefined, bare: string | undefined) => {
      const value = (quoted ?? bare ?? "").trim();
      switch (key.toLowerCase()) {
        case "type": {
          const t = value.toLowerCase().replace(/s$/, "");
          if ((SEARCH_TYPES as readonly string[]).includes(t)) types.add(t as SearchType);
          else return whole; // not an operator after all
          break;
        }
        case "book":
          if (value) books.add(value.toLowerCase());
          break;
        case "shelf":
          if (value) shelves.add(value.toLowerCase());
          break;
        case "tag": {
          const t = parseTag(value);
          if (t) tags.push(t);
          break;
        }
        case "after":
          if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))) after = value;
          else return whole;
          break;
      }
      return " ";
    })
    .replace(/\s+/g, " ")
    .trim();
  return {
    text,
    filters: SearchFilters.parse({
      types: [...types],
      bookSlugs: [...books],
      shelfSlugs: [...shelves],
      tags,
      updatedAfter: after,
    }),
  };
}

export function hasCriteria(p: ParsedSearch): boolean {
  const f = p.filters;
  return !!p.text || f.tags.length > 0 || f.bookSlugs.length > 0 || f.shelfSlugs.length > 0 || !!f.updatedAfter;
}
