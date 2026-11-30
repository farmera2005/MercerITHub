import { describe, expect, it } from "vitest";
import { diffDocs } from "./diff";
import type { PMDoc } from "./types";

const p = (id: string, text: string) => ({ type: "paragraph", attrs: { id }, content: [{ type: "text", text }] });

describe("diffDocs", () => {
  it("aligns by anchor and marks same / changed / added / removed", async () => {
    const a: PMDoc = {
      type: "doc",
      content: [p("p1", "Keep me"), p("p2", "Restart the old service"), p("p3", "Goodbye")],
    };
    const b: PMDoc = {
      type: "doc",
      content: [p("p1", "Keep me"), p("p2", "Restart the new service"), p("p4", "Hello")],
    };
    const rows = await diffDocs(a, b);
    expect(rows.map((r) => [r.kind, r.anchor])).toEqual([
      ["same", "p1"],
      ["changed", "p2"],
      ["removed", "p3"],
      ["added", "p4"],
    ]);
    const changed = rows[1]!;
    expect(changed.left).toContain("<del>old</del>");
    expect(changed.right).toContain("<ins>new</ins>");
    expect(changed.left).not.toContain("<ins>");
  });

  it("escapes text in word diffs", async () => {
    const a: PMDoc = { type: "doc", content: [p("p1", "a <b>")] };
    const b: PMDoc = { type: "doc", content: [p("p1", "a <script>")] };
    const [row] = await diffDocs(a, b);
    expect(row!.right).toContain("&#60;");
    expect(row!.right).not.toMatch(/<script|<b>/);
  });
});
