import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "./openapi";

describe("OpenAPI document", () => {
  it("lists every feature's endpoints with their query schemas", () => {
    const doc = buildOpenApiDocument();
    expect(Object.keys(doc.paths ?? {})).toEqual(expect.arrayContaining(["/api/v1/system/info", "/api/v1/search"]));
    const search = doc.paths?.["/api/v1/search"]?.get;
    expect(search?.parameters?.map((p) => ("name" in p ? p.name : ""))).toEqual(
      expect.arrayContaining(["q", "type", "book", "shelf", "tag", "after", "page"]),
    );
    expect(doc.components?.schemas).toHaveProperty("SearchResponse");
  });

  it("documents the service desk API", () => {
    const doc = buildOpenApiDocument();
    expect(Object.keys(doc.paths ?? {})).toEqual(
      expect.arrayContaining([
        "/api/v1/tickets",
        "/api/v1/tickets/{key}",
        "/api/v1/tickets/{key}/comments",
        "/api/v1/catalog",
        "/api/v1/catalog/{slug}/requests",
      ]),
    );
    expect(Object.keys(doc.paths?.["/api/v1/tickets"] ?? {})).toEqual(expect.arrayContaining(["get", "post"]));
    expect(Object.keys(doc.paths?.["/api/v1/tickets/{key}"] ?? {})).toEqual(
      expect.arrayContaining(["get", "patch", "delete"]),
    );
    expect(doc.components?.schemas).toHaveProperty("Ticket");
    expect(doc.components?.schemas).toHaveProperty("CatalogItem");
  });
});
