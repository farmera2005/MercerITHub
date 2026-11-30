import { z } from "zod";
import { defineEndpoint } from "@/server/api";
import { SEARCH_TYPES, SearchInput } from "./search/parse";

export const SearchResultSchema = z
  .object({
    type: z.enum(SEARCH_TYPES),
    id: z.uuid(),
    title: z.string(),
    url: z.string().meta({ description: "App-relative link; pages include the #anchor of the best block" }),
    context: z.array(z.string()),
    section: z.string().nullable(),
    snippet: z.array(z.object({ text: z.string(), hit: z.boolean() })),
    isSensitive: z.boolean(),
  })
  .meta({ id: "SearchResult" });

export const SearchResponseSchema = z
  .object({
    results: z.array(SearchResultSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .meta({ id: "SearchResponse" });

export const endpoints = {
  search: defineEndpoint({
    method: "GET",
    path: "/api/v1/search",
    summary: "Keyword search over docs the caller can view",
    tags: ["Docs"],
    auth: { scope: "docs:read" },
    query: SearchInput,
    response: SearchResponseSchema,
  }),
};
