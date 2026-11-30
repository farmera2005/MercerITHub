import { MarkdownManager } from "@tiptap/markdown";
import { Marked } from "marked";
import { docExtensions } from "../editor/extensions";
import { ensureBlockIds, reconcileBlockIds } from "./ids";
import type { PMDoc } from "./types";

/**
 * Markdown ⇄ document, without an editor (used by the Markdown mode, imports and exports).
 * One manager per process, with its own Marked instance (the global one accumulates tokenizers).
 */
let manager: MarkdownManager | undefined;
function md(): MarkdownManager {
  manager ??= new MarkdownManager({
    extensions: docExtensions(),
    marked: new Marked() as never,
    indentation: { style: "space", size: 2 },
  });
  return manager;
}

export function docToMarkdown(doc: PMDoc): string {
  return md().serialize(doc as never);
}

/** Parses Markdown and keeps the #anchors of blocks that match the previous version. */
export function markdownToDoc(markdown: string, previous?: PMDoc | null): PMDoc {
  const parsed = md().parse(markdown) as PMDoc;
  const doc: PMDoc =
    parsed?.type === "doc" && Array.isArray(parsed.content) && parsed.content.length
      ? parsed
      : { type: "doc", content: [{ type: "paragraph" }] };
  return ensureBlockIds(reconcileBlockIds(previous, doc));
}
