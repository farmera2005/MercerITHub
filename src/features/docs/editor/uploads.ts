"use client";

import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { uploadFile, type UploadedFile } from "../upload-client";

/**
 * Paste or drop files into the editor: each file gets an "Uploading…" placeholder at the drop
 * point (mapped through later edits), is uploaded to the page, waits for the virus scan, and is
 * then inserted as an image (allowlisted image types) or as a link to the file.
 */

type Meta = { add: { id: string; pos: number; name: string } } | { remove: { id: string } };
const key = new PluginKey<DecorationSet>("uploadPlaceholders");

function placeholderAt(state: EditorState, id: string): number | null {
  const found = key.getState(state)?.find(undefined, undefined, (spec) => spec.uploadId === id);
  return found?.length ? found[0]!.from : null;
}

export interface UploadOptions {
  pageId: string | undefined;
  onError: (message: string) => void;
}

export const FileUploads = Extension.create<UploadOptions>({
  name: "fileUploads",
  addOptions() {
    return { pageId: undefined, onError: () => {} };
  },
  addProseMirrorPlugins() {
    const editor = this.editor;
    const opts = this.options;
    const start = (files: File[], pos: number) => {
      if (!opts.pageId || files.length === 0) return false;
      for (const file of files) void uploadOne(editor, opts, file, pos);
      return true;
    };
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            let next = set.map(tr.mapping, tr.doc);
            const meta = tr.getMeta(key) as Meta | undefined;
            if (meta && "add" in meta) {
              const el = document.createElement("span");
              el.className = "upload-placeholder";
              el.setAttribute("data-testid", "upload-placeholder");
              el.textContent = `Uploading ${meta.add.name}…`;
              next = next.add(tr.doc, [Decoration.widget(meta.add.pos, el, { uploadId: meta.add.id })]);
            } else if (meta && "remove" in meta) {
              next = next.remove(next.find(undefined, undefined, (spec) => spec.uploadId === meta.remove.id));
            }
            return next;
          },
        },
        props: {
          decorations(state) {
            return key.getState(state);
          },
          handlePaste(view, event) {
            const files = Array.from(event.clipboardData?.files ?? []);
            if (!files.length) return false;
            return start(files, view.state.selection.from);
          },
          handleDrop(view, event) {
            const files = Array.from(event.dataTransfer?.files ?? []);
            if (!files.length) return false;
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
            event.preventDefault();
            return start(files, at?.pos ?? view.state.selection.from);
          },
        },
      }),
    ];
  },
});

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

async function waitForScan(url: string, timeoutMs = 60_000): Promise<"clean" | "pending"> {
  const until = Date.now() + timeoutMs;
  for (let delay = 500; Date.now() < until; delay = Math.min(delay * 1.5, 3000)) {
    const res = await fetch(url, { method: "HEAD", cache: "no-store" });
    if (res.ok) return "clean";
    if (res.status === 410) throw new Error("The virus scanner blocked this file.");
    if (res.status !== 409) throw new Error(`Upload check failed (${res.status}).`);
    await new Promise((r) => setTimeout(r, delay));
  }
  return "pending";
}

async function uploadOne(editor: Editor, opts: UploadOptions, file: File, pos: number) {
  const id = crypto.randomUUID();
  editor.view.dispatch(editor.state.tr.setMeta(key, { add: { id, pos, name: file.name } } satisfies Meta));
  let uploaded: UploadedFile | undefined;
  try {
    uploaded = await uploadFile(opts.pageId!, file);
    await waitForScan(uploaded.url); // still pending after a minute: insert anyway; it shows once scanned
  } catch (err) {
    opts.onError(`${file.name}: ${(err as Error).message}`);
  }
  const at = placeholderAt(editor.state, id);
  editor.view.dispatch(editor.state.tr.setMeta(key, { remove: { id } } satisfies Meta));
  if (!uploaded || at === null || editor.isDestroyed) return;
  const content =
    uploaded.kind === "IMAGE" && IMAGE_TYPES.has(file.type)
      ? { type: "image", attrs: { src: uploaded.url, alt: uploaded.filename } }
      : { type: "text", text: uploaded.filename, marks: [{ type: "link", attrs: { href: uploaded.url } }] };
  editor.chain().insertContentAt(at, content).run();
}
