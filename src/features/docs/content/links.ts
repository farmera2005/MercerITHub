import type { PMDoc, PMNode } from "./types";

export interface ExtractedLink {
  kind: "LINK" | "INCLUDE";
  targetPageId: string;
  anchor?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Internal links (link marks carrying a `pageId` attribute, set by the page picker and the
 * BookStack importer) and include nodes. Used for backlinks, the broken-link report and
 * re-rendering pages whose included sections change.
 */
export function extractLinks(doc: PMDoc): ExtractedLink[] {
  const out: ExtractedLink[] = [];
  const walk = (node: PMNode) => {
    if (node.type === "include" && typeof node.attrs?.pageId === "string" && UUID.test(node.attrs.pageId)) {
      out.push({
        kind: "INCLUDE",
        targetPageId: node.attrs.pageId,
        anchor: (node.attrs.anchor as string) || undefined,
      });
    }
    for (const m of node.marks ?? []) {
      if (m.type === "link" && typeof m.attrs?.pageId === "string" && UUID.test(m.attrs.pageId)) {
        out.push({ kind: "LINK", targetPageId: m.attrs.pageId, anchor: (m.attrs.anchor as string) || undefined });
      }
    }
    node.content?.forEach(walk);
  };
  walk(doc);
  return out;
}
