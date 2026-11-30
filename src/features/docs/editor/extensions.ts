import {
  Extension,
  Node,
  createAtomBlockMarkdownSpec,
  createBlockMarkdownSpec,
  mergeAttributes,
  type Extensions,
} from "@tiptap/core";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import { Image } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import { StarterKit } from "@tiptap/starter-kit";
import { common, createLowlight } from "lowlight";
import { ANCHORED_TYPES } from "../content/types";

/**
 * The document schema, shared by the browser editor and the server renderer.
 * Keep this list free of React and DOM-only code.
 */

export const lowlight = createLowlight(common);

const ANCHORED = ANCHORED_TYPES.filter((t) => t !== "mermaid"); // Mermaid is a codeBlock with language "mermaid"

/** Every block gets an `id` (its #anchor). Pasted content loses its ids so copies get new ones. */
export const BlockId = Extension.create({
  name: "blockId",
  addGlobalAttributes() {
    return [
      {
        types: [...ANCHORED],
        attributes: {
          id: {
            default: null,
            parseHTML: (el) => el.getAttribute("id") ?? el.getAttribute("data-id"),
            renderHTML: (attrs) => (attrs.id ? { id: attrs.id } : {}),
            keepOnSplit: false,
          },
        },
      },
    ];
  },
  addProseMirrorPlugins() {
    const strip = (fragment: Fragment): Fragment => {
      const nodes: PMNode[] = [];
      fragment.forEach((node) => {
        const attrs = "id" in node.attrs ? { ...node.attrs, id: null } : node.attrs;
        nodes.push(node.type.create(attrs, strip(node.content), node.marks));
      });
      return Fragment.from(nodes);
    };
    return [
      new Plugin({
        key: new PluginKey("blockIdPaste"),
        props: { transformPasted: (slice) => new Slice(strip(slice.content), slice.openStart, slice.openEnd) },
      }),
    ];
  },
});

/** Internal links remember the target page (and anchor), so renames/moves keep the link graph. */
export const InternalLinkAttributes = Extension.create({
  name: "internalLinkAttributes",
  addGlobalAttributes() {
    return [
      {
        types: ["link"],
        attributes: {
          pageId: {
            default: null,
            parseHTML: (el) => el.getAttribute("data-page-id"),
            renderHTML: (a) => (a.pageId ? { "data-page-id": a.pageId } : {}),
          },
          anchor: {
            default: null,
            parseHTML: (el) => el.getAttribute("data-anchor"),
            renderHTML: (a) => (a.anchor ? { "data-anchor": a.anchor } : {}),
          },
        },
      },
    ];
  },
});

export type CalloutVariant = "info" | "warning" | "danger";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: {
      setCallout: (variant: CalloutVariant) => ReturnType;
      toggleCallout: (variant: CalloutVariant) => ReturnType;
    };
    include: { insertInclude: (attrs: { pageId: string; anchor?: string | null; label?: string }) => ReturnType };
  }
}

/** Info / warning / danger box. Markdown: `:::callout {variant="warning"}` … `:::`. */
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      variant: {
        default: "info",
        // Our markup (data-callout), or BookStack's <p class="callout warning"> (success → info).
        parseHTML: (el) =>
          el.getAttribute("data-callout") ??
          ["warning", "danger", "info"].find((v) => el.classList.contains(v)) ??
          "info",
        renderHTML: (a) => ({ "data-callout": a.variant, class: `callout callout-${a.variant}` }),
      },
    };
  },
  parseHTML() {
    return [
      { tag: "div[data-callout]" },
      // BookStack callouts: <p class="callout info">. Higher priority than the plain "p" rule.
      {
        tag: "p.callout",
        priority: 60,
        contentElement: (el) => {
          const div = (el as HTMLElement).ownerDocument.createElement("div");
          const p = (el as HTMLElement).ownerDocument.createElement("p");
          p.innerHTML = (el as HTMLElement).innerHTML;
          div.appendChild(p);
          return div;
        },
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes), 0];
  },
  addCommands() {
    return {
      setCallout:
        (variant) =>
        ({ commands }) =>
          commands.wrapIn(this.name, { variant }),
      toggleCallout:
        (variant) =>
        ({ commands }) =>
          commands.toggleWrap(this.name, { variant }),
    };
  },
  ...createBlockMarkdownSpec({ nodeName: "callout", content: "block", allowedAttributes: ["variant", "id"] }),
});

/**
 * Embeds a section of another page by reference (decision 12f). Stored as a placeholder;
 * the content is resolved when the page is viewed, for that viewer's permissions.
 * Markdown: `:::include {pageId="…" anchor="…"}`.
 */
export const Include = Node.create({
  name: "include",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      pageId: { default: null, parseHTML: (el) => el.getAttribute("data-page-id") },
      anchor: { default: null, parseHTML: (el) => el.getAttribute("data-anchor") },
      label: { default: "", parseHTML: (el) => el.textContent ?? "" },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-include]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const { pageId, anchor, label } = node.attrs as { pageId: string; anchor: string | null; label: string };
    return [
      "div",
      mergeAttributes({
        id: HTMLAttributes.id,
        "data-include": `${pageId}${anchor ? `#${anchor}` : ""}`,
        "data-page-id": pageId,
        ...(anchor ? { "data-anchor": anchor } : {}),
      }),
      `Included: ${label || "section of another page"}`,
    ];
  },
  renderText: ({ node }) => `[Included: ${node.attrs.label || "section"}]`,
  addCommands() {
    return {
      insertInclude:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs }),
    };
  },
  ...createAtomBlockMarkdownSpec({ nodeName: "include", allowedAttributes: ["pageId", "anchor", "label", "id"] }),
});

/** The shared schema. `forEditor` adds editing-only behaviour (paste id stripping is always on). */
export function docExtensions(): Extensions {
  return [
    StarterKit.configure({
      codeBlock: false,
      heading: { levels: [1, 2, 3, 4] },
      link: {
        openOnClick: false,
        autolink: true,
        protocols: [],
        HTMLAttributes: { target: null, rel: null, class: null },
        isAllowedUri: (url, ctx) => /^(https?:|mailto:|tel:|\/(?!\/)|#)/i.test(url) && ctx.defaultValidate(url),
      },
    }),
    CodeBlockLowlight.configure({ lowlight, defaultLanguage: null }),
    TableKit.configure({ table: { resizable: false, renderWrapper: false } }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Details.configure({ persist: true }),
    DetailsSummary,
    DetailsContent,
    Image.configure({ inline: false, allowBase64: false }),
    Callout,
    Include,
    BlockId,
    InternalLinkAttributes,
  ];
}
