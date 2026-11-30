import { describe, expect, it } from "vitest";
import { docText, extractBlocks } from "./blocks";
import { ensureBlockIds } from "./ids";
import type { PMDoc } from "./types";

const t = (text: string) => ({ type: "text", text });
const doc: PMDoc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2, id: "hInstall" }, content: [t("Install")] },
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [t("Run the "), { type: "text", text: "installer", marks: [{ type: "bold" }] }],
    },
    { type: "heading", attrs: { level: 3, id: "hPre" }, content: [t("Prerequisites")] },
    {
      type: "bulletList",
      attrs: { id: "ul" },
      content: [
        {
          type: "listItem",
          attrs: { id: "li1" },
          content: [{ type: "paragraph", attrs: { id: "p2" }, content: [t("Admin rights")] }],
        },
      ],
    },
    {
      type: "callout",
      attrs: { id: "c1", variant: "warning" },
      content: [{ type: "paragraph", attrs: { id: "p3" }, content: [t("Back up first")] }],
    },
    { type: "codeBlock", attrs: { id: "code1", language: "bash" }, content: [t("sudo ./install.sh")] },
    { type: "heading", attrs: { level: 2, id: "hUse" }, content: [t("Use")] },
    {
      type: "table",
      attrs: { id: "tbl" },
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableHeader", content: [{ type: "paragraph", content: [t("Site")] }] },
            { type: "tableHeader", content: [{ type: "paragraph", content: [t("IP")] }] },
          ],
        },
        {
          type: "tableRow",
          content: [
            { type: "tableCell", content: [{ type: "paragraph", content: [t("Celina")] }] },
            { type: "tableCell", content: [{ type: "paragraph", content: [t("10.1.0.1")] }] },
          ],
        },
      ],
    },
    { type: "mermaid", attrs: { id: "m1", source: "graph TD; A-->B" } },
  ],
};

describe("extractBlocks", () => {
  it("lists searchable blocks with kinds and heading paths", () => {
    expect(extractBlocks(doc).map((b) => [b.anchor, b.kind, b.headingPath, b.text])).toEqual([
      ["hInstall", "HEADING", "", "Install"],
      ["p1", "PARAGRAPH", "Install", "Run the installer"],
      ["hPre", "HEADING", "Install", "Prerequisites"],
      ["p2", "LIST_ITEM", "Install › Prerequisites", "Admin rights"],
      ["p3", "CALLOUT", "Install › Prerequisites", "Back up first"],
      ["code1", "CODE", "Install › Prerequisites", "sudo ./install.sh"],
      ["hUse", "HEADING", "", "Use"],
      ["tbl", "TABLE", "Use", "Site | IP\nCelina | 10.1.0.1"],
    ]);
    expect(docText(doc)).toContain("Back up first");
  });
});

describe("ensureBlockIds", () => {
  it("adds missing ids, keeps valid ones, fixes duplicates and invalid ones", () => {
    const input: PMDoc = {
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "bkmrk-keep-me" }, content: [t("a")] },
        { type: "paragraph", content: [t("b")] },
        { type: "paragraph", attrs: { id: "bkmrk-keep-me" }, content: [t("c")] },
        { type: "heading", attrs: { level: 2, id: "9 bad id" }, content: [t("d")] },
      ],
    };
    const out = ensureBlockIds(input);
    const ids = out.content.map((n) => n.attrs!.id as string);
    expect(ids[0]).toBe("bkmrk-keep-me");
    expect(new Set(ids).size).toBe(4);
    expect(ids.every((id) => /^[A-Za-z][\w-]*$/.test(id))).toBe(true);
    expect(input.content[1]!.attrs).toBeUndefined(); // input untouched
  });
});
