import type { BlockKind } from "@/generated/prisma/enums";
import type { PMDoc, PMNode } from "./types";

export interface ExtractedBlock {
  anchor: string;
  kind: BlockKind;
  position: number;
  headingPath: string;
  text: string;
}

/** Plain text of a node (inline content), with hard breaks as newlines. */
export function textOf(node: PMNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "image") return typeof node.attrs?.alt === "string" ? node.attrs.alt : "";
  return (node.content ?? []).map(textOf).join("");
}

/** Text of a block, with child blocks separated by newlines (tables: cells by " | "). */
export function blockText(node: PMNode): string {
  if (node.type === "table") {
    return (node.content ?? [])
      .map((row) => (row.content ?? []).map((cell) => blockText(cell).replace(/\s+/g, " ").trim()).join(" | "))
      .join("\n");
  }
  if (!node.content) return textOf(node);
  const inline = node.content.every((c) => c.type === "text" || c.type === "hardBreak" || c.type === "image");
  return inline ? textOf(node) : node.content.map(blockText).filter(Boolean).join("\n");
}

/**
 * The searchable blocks of a page, in document order: headings, paragraphs (kind from their
 * container: list item, callout, quote), code blocks, whole tables and details summaries.
 * `headingPath` is the chain of headings above the block ("Install › Prerequisites").
 * Mermaid diagrams and includes are not indexed (an include's text belongs to its source page).
 */
export function extractBlocks(doc: PMDoc): ExtractedBlock[] {
  const blocks: ExtractedBlock[] = [];
  const headings: Array<{ level: number; text: string }> = [];
  const path = () => headings.map((h) => h.text).join(" › ");

  const push = (node: PMNode, kind: BlockKind, text: string) => {
    const anchor = node.attrs?.id;
    const clean = text.replace(/[ \t]+/g, " ").trim();
    if (typeof anchor !== "string" || !clean) return;
    blocks.push({ anchor, kind, position: blocks.length, headingPath: path(), text: clean });
  };

  const walk = (node: PMNode, container: BlockKind) => {
    switch (node.type) {
      case "heading": {
        const level = Number(node.attrs?.level ?? 1);
        while (headings.length && headings[headings.length - 1]!.level >= level) headings.pop();
        push(node, "HEADING", textOf(node));
        headings.push({ level, text: textOf(node).trim() });
        return;
      }
      case "paragraph":
        push(node, container, textOf(node));
        return;
      case "codeBlock":
        push(node, "CODE", textOf(node));
        return;
      case "table":
        push(node, "TABLE", blockText(node));
        return;
      case "detailsSummary":
        push(node, "PARAGRAPH", textOf(node));
        return;
      case "mermaid":
      case "include":
        return;
      case "listItem":
      case "taskItem":
        node.content?.forEach((c) => walk(c, "LIST_ITEM"));
        return;
      case "callout":
        node.content?.forEach((c) => walk(c, "CALLOUT"));
        return;
      case "blockquote":
        node.content?.forEach((c) => walk(c, "QUOTE"));
        return;
      default:
        node.content?.forEach((c) => walk(c, container));
    }
  };
  doc.content.forEach((n) => walk(n, "PARAGRAPH"));
  return blocks;
}

/** Plain text of the whole page (stored in page_revisions.text). */
export function docText(doc: PMDoc): string {
  return extractBlocks(doc)
    .map((b) => b.text)
    .join("\n\n");
}
