import { describe, expect, it } from "vitest";
import { slugify, uniqueSlug } from "./slug";

describe("slugify", () => {
  it("makes URL-safe ASCII slugs", () => {
    expect(slugify("Firewall Rules (HQ) – 2026")).toBe("firewall-rules-hq-2026");
    expect(slugify("Café & Crème")).toBe("cafe-and-creme");
    expect(slugify("  ---  ")).toBe("untitled");
    expect(slugify("x".repeat(200))).toHaveLength(80);
  });
  it("de-duplicates", () => {
    expect(uniqueSlug("Runbooks", new Set(["runbooks", "runbooks-2"]))).toBe("runbooks-3");
    expect(uniqueSlug("New", new Set())).toBe("new");
  });
});
