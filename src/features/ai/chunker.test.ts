import { describe, expect, it } from "vitest";
import { CHUNK_MAX_TOKENS, chunkBlocks, chunkPage, contextPrefix, type ChunkBlock } from "./chunker";

const meta = {
  pageTitle: "Scale house printers",
  bookName: "Site systems",
  chapterName: "Celina",
  shelfNames: ["Infrastructure", "Runbooks & DR"],
  tags: ["printer", "site: Celina"],
};

let n = 0;
const h = (text: string, headingPath = ""): ChunkBlock => ({ anchor: `a${n++}`, kind: "HEADING", headingPath, text });
const p = (text: string, headingPath = ""): ChunkBlock => ({ anchor: `a${n++}`, kind: "PARAGRAPH", headingPath, text });
const words = (count: number, word = "label") => Array.from({ length: count }, () => word).join(" ");

describe("chunkPage", () => {
  it("splits at headings, keeps each block's anchor, and prefixes where the chunk sits", () => {
    const blocks = [
      h("Clearing a jam"),
      p(words(260), "Clearing a jam"), // ~400 tokens with the heading: one chunk
      h("Replacing the ribbon"),
      p(words(260, "ribbon"), "Replacing the ribbon"),
    ];
    const chunks = chunkPage(blocks, meta);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({
      position: 0,
      anchor: blocks[0]!.anchor,
      anchors: [blocks[0]!.anchor, blocks[1]!.anchor],
      headingPath: "Clearing a jam",
      contextPrefix:
        "Infrastructure / Runbooks & DR > Site systems > Celina > Scale house printers > Clearing a jam [printer, site: Celina]",
    });
    expect(chunks[1]!.text.startsWith("Replacing the ribbon\n\nribbon")).toBe(true);
  });

  it("merges small sections and splits long ones at block boundaries", () => {
    const small = [h("One"), p("Short.", "One"), h("Two"), p("Also short.", "Two"), h("Three"), p("Tiny.", "Three")];
    expect(chunkPage(small, meta)).toHaveLength(1);

    const long = [h("Big section"), ...Array.from({ length: 12 }, () => p(words(150), "Big section"))];
    const chunks = chunkPage(long, meta);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.tokenCount).toBeLessThanOrEqual(CHUNK_MAX_TOKENS + 10);
    expect(chunks.flatMap((c) => c.anchors)).toEqual(long.map((b) => b.anchor)); // nothing lost or repeated
  });

  it("masks secrets before hashing, and the hash changes only when the text or its place does", () => {
    const [masked] = chunkPage([h("Admin login"), p("password: Harvest#2026", "Admin login")], meta);
    expect(masked!.text).toContain("[masked password]");
    expect(masked!.text).not.toContain("Harvest#2026");

    const blocks = [h("Steps"), p("Hold the zero key.", "Steps")];
    const a = chunkPage(blocks, meta)[0]!;
    expect(
      chunkPage(
        blocks.map((b) => ({ ...b, anchor: `${b.anchor}x` })),
        meta,
      )[0]!.contentHash,
    ).toBe(a.contentHash);
    expect(chunkPage(blocks, { ...meta, bookName: "Moved" })[0]!.contentHash).not.toBe(a.contentHash);
    expect(chunkPage([h("Steps"), p("Hold the tare key.", "Steps")], meta)[0]!.contentHash).not.toBe(a.contentHash);
  });

  it("makes no chunks for an empty page, and leaves out empty parts of the prefix", () => {
    expect(chunkPage([], meta)).toEqual([]);
    expect(contextPrefix({ pageTitle: "VPN", bookName: "Remote access", shelfNames: [], tags: [] }, "")).toBe(
      "Remote access > VPN",
    );
  });
});

describe("chunkBlocks", () => {
  it("splits a chunk's text back into its blocks, one per anchor, even with blank lines inside a block", () => {
    const blocks = [h("Config"), { ...p("line one\n\n\nline two", "Config"), kind: "CODE" }, p("After.", "Config")];
    const [c] = chunkPage(blocks, meta);
    expect(chunkBlocks(c!.text)).toEqual(["Config", "line one\nline two", "After."]);
    expect(chunkBlocks(c!.text)).toHaveLength(c!.anchors.length);
  });
});
