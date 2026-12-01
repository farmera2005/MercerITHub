import "server-only";
import { JSDOM } from "jsdom";

/**
 * Plain text from sanitized ticket HTML: for search, previews, email text parts and (Phase 3)
 * AI. Paragraphs and list items keep their line breaks.
 */
/** Blocks followed by a blank line. */
const PARAGRAPH = new Set(["P", "UL", "OL", "BLOCKQUOTE", "PRE", "TABLE", "H1", "H2", "H3", "H4", "H5", "H6"]);
/** Blocks on a line of their own. */
const LINE = new Set(["LI", "DIV", "TR", "SECTION", "ARTICLE", "HEADER", "FOOTER"]);

export function htmlToText(html: string): string {
  if (!html.trim()) return "";
  const frag = JSDOM.fragment(html);
  let out = "";
  const newline = () => {
    if (out && !out.endsWith("\n")) out += "\n";
  };
  const blankLine = () => {
    newline();
    if (out && !out.endsWith("\n\n")) out += "\n";
  };
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      out += (node.textContent ?? "").replace(/\s+/g, " ");
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName;
    if (tag === "BR") {
      out += "\n";
      return;
    }
    if (tag === "IMG") {
      const alt = el.getAttribute("alt");
      if (alt) out += `[${alt}]`;
      return;
    }
    if (PARAGRAPH.has(tag) || LINE.has(tag)) newline();
    if (tag === "LI") out += "- ";
    if (tag === "PRE") out += el.textContent ?? "";
    else el.childNodes.forEach(walk);
    if (tag === "TD" || tag === "TH") out += "\t";
    if (PARAGRAPH.has(tag)) blankLine();
    else if (LINE.has(tag)) newline();
  };
  frag.childNodes.forEach(walk);
  return out
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, "").replace(/^ +/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The first `max` characters of the text, cut at a word, for previews and notifications. */
export function preview(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(" ") > max * 0.6 ? cut.lastIndexOf(" ") : max).trimEnd()}…`;
}
