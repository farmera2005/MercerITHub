import "server-only";
import createDOMPurify, { type Config } from "dompurify";
import { JSDOM } from "jsdom";

/**
 * Server-side HTML sanitizer for page content (and, in Phase 2, email bodies).
 * Allowlist only; scripts, event handlers, styles, iframes and unknown protocols are dropped.
 */
const window = new JSDOM("").window;
const purify = createDOMPurify(window as unknown as Parameters<typeof createDOMPurify>[0]);

const CONFIG: Config = {
  ALLOWED_TAGS: [
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "br",
    "hr",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "del",
    "mark",
    "sub",
    "sup",
    "code",
    "pre",
    "kbd",
    "a",
    "blockquote",
    "ul",
    "ol",
    "li",
    "label",
    "input",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
    "colgroup",
    "col",
    "caption",
    "img",
    "details",
    "summary",
    "div",
    "span",
    "figure",
    "figcaption",
  ],
  ALLOWED_ATTR: [
    "id",
    "href",
    "title",
    "alt",
    "src",
    "width",
    "height",
    "colspan",
    "rowspan",
    "colwidth",
    "start",
    "type",
    "checked",
    "disabled",
    "open",
    "class",
    "target",
    "rel",
    "data-type",
    "data-id",
    "data-callout",
    "data-checked",
    "data-include",
    "data-page-id",
    "data-anchor",
    "data-language",
    "data-mermaid",
    "data-attachment-id",
  ],
  // DOMPurify's default pattern minus extra protocols: http(s)/mailto/tel URLs and scheme-less
  // values. (It is also applied to ordinary attribute values such as type="checkbox".)
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  ALLOW_DATA_ATTR: true, // filtered to DATA_ATTRS in the hook below
  KEEP_CONTENT: true,
};

const DATA_ATTRS = new Set([
  "data-type",
  "data-id",
  "data-callout",
  "data-checked",
  "data-include",
  "data-page-id",
  "data-anchor",
  "data-language",
  "data-mermaid",
  "data-attachment-id",
]);

let hooked = false;
function installHooks() {
  if (hooked) return;
  hooked = true;
  purify.addHook("uponSanitizeAttribute", (_node, data) => {
    if (data.attrName.startsWith("data-") && !DATA_ATTRS.has(data.attrName)) data.keepAttr = false;
  });
  purify.addHook("afterSanitizeAttributes", (node) => {
    const el = node as Element;
    if (el.tagName === "A") {
      const href = el.getAttribute("href") ?? "";
      if (/^https?:/i.test(href)) {
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      } else {
        el.removeAttribute("target");
      }
    }
    if (el.tagName === "INPUT") {
      // Only read-only task-list checkboxes survive.
      if (el.getAttribute("type") !== "checkbox") el.remove();
      else el.setAttribute("disabled", "");
    }
    if (el.tagName === "IMG") {
      // Images must come from our own file store (no external tracking pixels).
      const src = el.getAttribute("src") ?? "";
      if (!src.startsWith("/api/files/")) el.removeAttribute("src");
    }
    if (el.hasAttribute("class")) {
      const allowed = (el.getAttribute("class") ?? "")
        .split(/\s+/)
        .filter((c) =>
          /^(language-[\w+-]+|hljs[\w-]*|callout|callout-(info|warning|danger)|task-list|mermaid|include|doc-[\w-]+)$/.test(
            c,
          ),
        );
      if (allowed.length) el.setAttribute("class", allowed.join(" "));
      else el.removeAttribute("class");
    }
  });
}

export function sanitizeHtml(html: string): string {
  installHooks();
  return purify.sanitize(html, CONFIG) as string;
}
