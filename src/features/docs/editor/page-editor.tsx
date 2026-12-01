"use client";

import { generateHTML } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import DOMPurify from "dompurify";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import type { ActionResult } from "@/server/actions";
import { docToMarkdown, markdownToDoc } from "../content/markdown";
import type { PMDoc } from "../content/types";
import { discardDraftAction, heartbeatAction, saveDraftAction } from "../editor-actions";
import { docExtensions } from "./extensions";
import { PagePicker } from "./page-picker";
import { Toolbar } from "./toolbar";
import { FileUploads } from "./uploads";

type Mode = "WYSIWYG" | "MARKDOWN";

export interface SaveButton {
  label: string;
  /** For never-published pages: submit for review instead of saving a draft. */
  submit: boolean;
  primary?: boolean;
}

export interface PageEditorProps {
  /** Page being edited; omitted when editing a template. */
  pageId?: string;
  initialTitle: string;
  initialContent: PMDoc;
  initialMode: Mode;
  baseRevisionId: string | null;
  /** An autosaved draft newer than what's live, offered for restore. */
  draft?: { title: string; content: PMDoc; mode: Mode; savedAt: string } | null;
  saveButtons: SaveButton[];
  save: (args: {
    title: string;
    content: PMDoc;
    mode: Mode;
    summary: string;
    submit: boolean;
  }) => Promise<ActionResult<{ url: string }>>;
  cancelHref: string;
  titleLabel?: string;
}

const AUTOSAVE_MS = 10_000;
const HEARTBEAT_MS = 15_000;

export function PageEditor(props: PageEditorProps) {
  const router = useRouter();
  const [title, setTitle] = useState(props.initialTitle);
  const [mode, setMode] = useState<Mode>(props.initialMode);
  const [markdown, setMarkdown] = useState(() =>
    props.initialMode === "MARKDOWN" ? docToMarkdown(props.initialContent) : "",
  );
  const [summary, setSummary] = useState("");
  const [dirty, setDirty] = useState(false);
  const [draftOffer, setDraftOffer] = useState(props.draft ?? null);
  const [autosavedAt, setAutosavedAt] = useState<string | null>(null);
  const [others, setOthers] = useState<Array<{ name: string; since: string }>>([]);
  const [picker, setPicker] = useState<"link" | "include" | null>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  // The document as of the last mode switch: Markdown parsing reconciles anchors against it.
  const [baseDoc, setBaseDoc] = useState<PMDoc>(props.initialContent);
  const pageId = props.pageId;
  const extensions = useMemo(
    () => [
      ...docExtensions(),
      Placeholder.configure({ placeholder: "Start writing, or pick a block type above…" }),
      // Paste or drop images and files (pages only; templates have nowhere to attach them).
      FileUploads.configure({ pageId, onError: (message) => setError(message) }),
    ],
    [pageId],
  );

  const editor = useEditor({
    extensions,
    content: props.initialContent,
    immediatelyRender: false,
    editorProps: { attributes: { class: "doc-content min-h-[50vh] px-6 py-4 outline-none", "data-testid": "editor" } },
    onUpdate: () => setDirty(true),
  });

  /**
   * The current document, whichever mode is active, as plain JSON. (ProseMirror builds attrs
   * with Object.create(null), which React's server-action serializer can't send.)
   */
  const currentDoc = useCallback((): PMDoc => {
    const doc =
      mode === "MARKDOWN" ? markdownToDoc(markdown, baseDoc) : ((editor?.getJSON() as PMDoc) ?? props.initialContent);
    return JSON.parse(JSON.stringify(doc)) as PMDoc;
  }, [mode, markdown, editor, props.initialContent, baseDoc]);

  // Mode switches convert between the editor document and Markdown (anchors reconciled).
  function switchMode(next: Mode) {
    if (next === mode || !editor) return;
    if (next === "MARKDOWN") {
      const doc = JSON.parse(JSON.stringify(editor.getJSON())) as PMDoc;
      setBaseDoc(doc);
      setMarkdown(docToMarkdown(doc));
    } else {
      const doc = markdownToDoc(markdown, baseDoc);
      setBaseDoc(doc);
      editor.commands.setContent(doc);
    }
    setMode(next);
  }

  // Autosave every 10 s while there are unsaved changes.
  const snapshot = useRef({ title, mode, markdown });
  useEffect(() => {
    snapshot.current = { title, mode, markdown };
  }, [title, mode, markdown]);
  useEffect(() => {
    if (!props.pageId) return;
    const id = setInterval(async () => {
      if (!dirty) return;
      const res = await saveDraftAction({
        pageId: props.pageId!,
        title: snapshot.current.title,
        content: currentDoc(),
        editorMode: snapshot.current.mode,
        baseRevisionId: props.baseRevisionId,
      });
      if (res.ok) {
        setAutosavedAt(new Date().toISOString());
        setDirty(false);
      }
    }, AUTOSAVE_MS);
    return () => clearInterval(id);
  }, [dirty, currentDoc, props.pageId, props.baseRevisionId]);

  // "Someone else is editing" heartbeat.
  useEffect(() => {
    if (!props.pageId) return;
    const pageId = props.pageId;
    const beat = async () => {
      const res = await heartbeatAction({ pageId, leaving: false });
      if (res.ok) setOthers(res.data.map((o) => ({ name: o.name, since: o.since })));
    };
    void beat();
    const id = setInterval(beat, HEARTBEAT_MS);
    return () => {
      clearInterval(id);
      void heartbeatAction({ pageId, leaving: true });
    };
  }, [props.pageId]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  function restoreDraft() {
    if (!draftOffer || !editor) return;
    setTitle(draftOffer.title);
    setBaseDoc(draftOffer.content);
    if (draftOffer.mode === "MARKDOWN") {
      setMarkdown(docToMarkdown(draftOffer.content));
      setMode("MARKDOWN");
    } else {
      editor.commands.setContent(draftOffer.content);
      setMode("WYSIWYG");
    }
    setDraftOffer(null);
    setDirty(true);
  }

  function discardOffer() {
    if (props.pageId) void discardDraftAction({ pageId: props.pageId });
    setDraftOffer(null);
  }

  function doSave(button: SaveButton) {
    setError(undefined);
    start(async () => {
      const res = await props.save({ title, content: currentDoc(), mode, summary, submit: button.submit });
      if (!res.ok) return setError(res.error);
      setDirty(false);
      router.push(res.data.url);
      router.refresh();
    });
  }

  // Ctrl/Cmd+S saves with the primary button.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        const primary = props.saveButtons.find((b) => b.primary) ?? props.saveButtons[0];
        if (primary && !pending) doSave(primary);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function onLinkClick() {
    if (!editor) return;
    if (editor.isActive("link")) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    setPicker("link");
  }

  const preview = useMemo(() => {
    if (mode !== "MARKDOWN") return "";
    try {
      return DOMPurify.sanitize(generateHTML(markdownToDoc(markdown, baseDoc) as never, docExtensions()));
    } catch {
      return "<p><em>Preview unavailable.</em></p>";
    }
  }, [mode, markdown, baseDoc]);

  return (
    <div className="grid gap-3">
      {draftOffer && (
        <Alert data-testid="draft-offer">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            You have unsaved changes from {formatDateTime(draftOffer.savedAt)}.
            <Button size="sm" onClick={restoreDraft}>
              Restore them
            </Button>
            <Button size="sm" variant="ghost" onClick={discardOffer}>
              Discard
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {others.length > 0 && (
        <Alert variant="warning" data-testid="others-editing">
          <AlertDescription>
            {others.map((o) => `${o.name} (since ${formatDateTime(o.since)})`).join(", ")}{" "}
            {others.length === 1 ? "is" : "are"} also editing this page. Coordinate before saving, or the later save
            will replace the earlier one.
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive" data-testid="save-error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Input
          aria-label={props.titleLabel ?? "Page title"}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setDirty(true);
          }}
          className="h-11 max-w-2xl flex-1 text-xl font-semibold"
        />
        <div className="flex rounded-md border p-0.5 text-sm" role="tablist" aria-label="Editor mode">
          {(["WYSIWYG", "MARKDOWN"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => switchMode(m)}
              className={`rounded px-3 py-1 ${mode === m ? "bg-accent font-medium" : ""}`}
            >
              {m === "WYSIWYG" ? "Visual" : "Markdown"}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-lg border">
        {mode === "WYSIWYG" && editor && (
          <>
            <Toolbar editor={editor} onLink={onLinkClick} onInclude={() => setPicker("include")} />
            {picker && (
              <div className="p-2">
                <PagePicker
                  title={picker === "link" ? "Link to a page" : "Include a section of another page"}
                  onClose={() => setPicker(null)}
                  onPick={({ page, anchor, label }) => {
                    if (picker === "link") {
                      const href = `${page.url}${anchor ? `#${anchor}` : ""}`;
                      const chain = editor.chain().focus();
                      if (editor.state.selection.empty) {
                        chain
                          .insertContent({
                            type: "text",
                            text: label,
                            marks: [{ type: "link", attrs: { href, pageId: page.id, anchor } }],
                          })
                          .run();
                      } else {
                        chain
                          .extendMarkRange("link")
                          .setLink({ href, pageId: page.id, anchor } as never)
                          .run();
                      }
                    } else {
                      editor.chain().focus().insertInclude({ pageId: page.id, anchor, label }).run();
                    }
                    setPicker(null);
                  }}
                />
                {picker === "link" && (
                  <div className="mt-2 flex items-center gap-2 text-sm">
                    <span className="text-muted-foreground">Or an external URL:</span>
                    <ExternalLinkInput
                      onSet={(url) => {
                        editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
                        setPicker(null);
                      }}
                    />
                  </div>
                )}
              </div>
            )}
            <EditorContent editor={editor} />
          </>
        )}
        {mode === "MARKDOWN" && (
          <div className="grid gap-0 lg:grid-cols-2">
            <Textarea
              aria-label="Markdown"
              data-testid="markdown-editor"
              value={markdown}
              onChange={(e) => {
                setMarkdown(e.target.value);
                setDirty(true);
              }}
              className="min-h-[60vh] rounded-none border-0 font-mono text-sm lg:border-r"
            />
            <div
              className="doc-content max-h-[70vh] overflow-auto px-6 py-4"
              data-testid="markdown-preview"
              dangerouslySetInnerHTML={{ __html: preview }}
            />
          </div>
        )}
      </div>

      <div className="bg-background sticky bottom-0 flex flex-wrap items-center gap-2 border-t py-3">
        {props.pageId && (
          <Input
            aria-label="Change summary"
            placeholder="What did you change? (optional)"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            className="max-w-md"
          />
        )}
        {props.saveButtons.map((b) => (
          <Button
            key={b.label}
            variant={b.primary ? "default" : "outline"}
            disabled={pending}
            onClick={() => doSave(b)}
          >
            {b.label}
          </Button>
        ))}
        <Button variant="ghost" onClick={() => router.push(props.cancelHref)} disabled={pending}>
          Cancel
        </Button>
        <span className="text-muted-foreground ml-auto text-xs" data-testid="autosave-status">
          {autosavedAt ? `Draft autosaved ${formatDateTime(autosavedAt)}` : dirty ? "Unsaved changes" : ""}
        </span>
      </div>
    </div>
  );
}

function ExternalLinkInput({ onSet }: { onSet: (url: string) => void }) {
  const [url, setUrl] = useState("https://");
  return (
    <form
      method="post"
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (/^(https?:\/\/|mailto:|tel:)/i.test(url)) onSet(url);
      }}
    >
      <Input value={url} onChange={(e) => setUrl(e.target.value)} className="h-8 w-72" aria-label="External URL" />
      <Button size="sm" type="submit">
        Set link
      </Button>
    </form>
  );
}
