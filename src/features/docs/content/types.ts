/** ProseMirror JSON as stored in page_revisions.content_json. */
export interface PMMark {
  type: string;
  attrs?: Record<string, unknown>;
}
export interface PMNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PMNode[];
  marks?: PMMark[];
  text?: string;
}
export interface PMDoc extends PMNode {
  type: "doc";
  content: PMNode[];
}

/** Block nodes that carry a stable `id` (their #anchor). */
export const ANCHORED_TYPES = [
  "heading",
  "paragraph",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "blockquote",
  "codeBlock",
  "table",
  "horizontalRule",
  "image",
  "details",
  "detailsSummary",
  "callout",
  "mermaid",
  "include",
] as const;

export const EMPTY_DOC: PMDoc = { type: "doc", content: [{ type: "paragraph" }] };
