import "server-only";
import { diffArrays, diffWords } from "diff";
import { blockText } from "./blocks";
import { renderDocHtml } from "./render";
import type { PMDoc, PMNode } from "./types";

export type DiffKind = "same" | "changed" | "added" | "removed";

export interface DiffRow {
  kind: DiffKind;
  anchor: string;
  /** Sanitized HTML for the old (left) and new (right) side; empty when absent. */
  left: string;
  right: string;
}

interface Block {
  anchor: string;
  type: string;
  text: string;
  node: PMNode;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function topBlocks(doc: PMDoc): Block[] {
  return doc.content.map((node, i) => ({
    anchor: typeof node.attrs?.id === "string" ? node.attrs.id : `__pos${i}`,
    type: node.type,
    text: blockText(node).trim(),
    node,
  }));
}

const render = (node: PMNode) => renderDocHtml({ type: "doc", content: [node] });

/** Word-level diff of a changed block's text, for one side ("old" shows deletions, "new" insertions). */
function wordDiff(oldText: string, newText: string, side: "old" | "new", type: string): string {
  const parts = diffWords(oldText, newText);
  const body = parts
    .map((p) => {
      if (p.added) return side === "new" ? `<ins>${esc(p.value)}</ins>` : "";
      if (p.removed) return side === "old" ? `<del>${esc(p.value)}</del>` : "";
      return esc(p.value);
    })
    .join("");
  const tag = type === "heading" ? "h3" : "p";
  return `<${tag} class="doc-diff-text">${body}</${tag}>`;
}

/**
 * Side-by-side diff of two revisions. Top-level blocks are aligned by their stable anchor
 * (so moved/edited paragraphs line up); changed blocks get a word-level diff.
 */
export async function diffDocs(oldDoc: PMDoc, newDoc: PMDoc): Promise<DiffRow[]> {
  const a = topBlocks(oldDoc);
  const b = topBlocks(newDoc);
  const byAnchorA = new Map(a.map((x) => [x.anchor, x]));
  const byAnchorB = new Map(b.map((x) => [x.anchor, x]));
  const rows: DiffRow[] = [];
  for (const part of diffArrays(
    a.map((x) => x.anchor),
    b.map((x) => x.anchor),
  )) {
    for (const anchor of part.value) {
      if (part.removed) {
        rows.push({ kind: "removed", anchor, left: await render(byAnchorA.get(anchor)!.node), right: "" });
      } else if (part.added) {
        rows.push({ kind: "added", anchor, left: "", right: await render(byAnchorB.get(anchor)!.node) });
      } else {
        const oa = byAnchorA.get(anchor)!;
        const nb = byAnchorB.get(anchor)!;
        if (JSON.stringify(oa.node) === JSON.stringify(nb.node)) {
          const html = await render(nb.node);
          rows.push({ kind: "same", anchor, left: html, right: html });
        } else if (oa.text !== nb.text && oa.type !== "table" && oa.type !== "codeBlock") {
          rows.push({
            kind: "changed",
            anchor,
            left: wordDiff(oa.text, nb.text, "old", oa.type),
            right: wordDiff(oa.text, nb.text, "new", nb.type),
          });
        } else {
          rows.push({ kind: "changed", anchor, left: await render(oa.node), right: await render(nb.node) });
        }
      }
    }
  }
  return rows;
}
