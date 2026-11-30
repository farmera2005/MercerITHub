import "server-only";
import { getSchema } from "@tiptap/core";
import { DOMSerializer, Node as PMNodeClass } from "@tiptap/pm/model";
import { toHtml } from "hast-util-to-html";
import { JSDOM } from "jsdom";
import { BadRequestError } from "@/server/errors";
import { docExtensions, lowlight } from "../editor/extensions";
import { sanitizeHtml } from "./sanitize";
import type { PMDoc } from "./types";

const schema = getSchema(docExtensions());
const serializer = DOMSerializer.fromSchema(schema);
const { document } = new JSDOM("<!doctype html><html><body></body></html>").window;

/** Validates JSON against the document schema (throws 400 on unknown nodes/attributes). */
export function parseDoc(doc: PMDoc) {
  try {
    const node = PMNodeClass.fromJSON(schema, doc);
    node.check();
    return node;
  } catch (err) {
    throw new BadRequestError(`The page content isn't valid: ${(err as Error).message}`);
  }
}

/**
 * PM JSON → sanitized HTML (stored on the revision, used for viewing and exports).
 * Code blocks are syntax-highlighted here; ```mermaid blocks become diagram placeholders
 * that the browser renders.
 */
export async function renderDocHtml(doc: PMDoc): Promise<string> {
  const node = parseDoc(doc);
  const container = document.createElement("div");
  container.appendChild(serializer.serializeFragment(node.content, { document }));

  for (const code of [...container.querySelectorAll("pre > code")]) {
    const pre = code.parentElement!;
    const lang = /language-([\w+-]+)/.exec(code.getAttribute("class") ?? "")?.[1];
    const source = code.textContent ?? "";
    if (lang === "mermaid") {
      const div = document.createElement("div");
      div.setAttribute("data-mermaid", "");
      if (pre.id) div.id = pre.id;
      div.textContent = source;
      pre.replaceWith(div);
      continue;
    }
    if (lang && lowlight.registered(lang)) {
      code.innerHTML = toHtml(lowlight.highlight(lang, source));
      code.classList.add("hljs");
    }
  }
  return sanitizeHtml(container.innerHTML);
}
