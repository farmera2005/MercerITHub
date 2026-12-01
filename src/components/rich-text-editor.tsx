"use client";

import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { Placeholder } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";
import { Bold, Code, Italic, Link2, List, ListOrdered, Quote, SquareCode, Unlink } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The editor for ticket descriptions, replies, notes and canned responses (PLAN.md §10.1 J):
 * the docs editor's basics without headings, tables or Markdown mode. Produces HTML; the server
 * sanitizes it before storing.
 */
export interface RichTextEditorHandle {
  /** Inserts HTML at the cursor (canned responses). */
  insertHtml(html: string): void;
  focus(): void;
  clear(): void;
}

export const RichTextEditor = forwardRef<
  RichTextEditorHandle,
  {
    id?: string;
    value: string;
    onChange: (html: string) => void;
    placeholder?: string;
    /** Taller box for descriptions; replies start small. */
    minHeight?: "sm" | "md" | "lg";
    className?: string;
    "aria-label"?: string;
    /** Ctrl/Cmd+Enter. */
    onSubmit?: () => void;
  }
>(function RichTextEditor({ id, value, onChange, placeholder, minHeight = "md", className, onSubmit, ...rest }, ref) {
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: false,
        horizontalRule: false,
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: { rel: "noopener noreferrer nofollow", target: null },
          isAllowedUri: (url, ctx) => /^(https?:|mailto:|tel:)/i.test(url) && ctx.defaultValidate(url),
        },
      }),
      Placeholder.configure({ placeholder: placeholder ?? "" }),
    ],
    content: value,
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": rest["aria-label"] ?? placeholder ?? "Text",
        class: cn(
          "rich-text px-3 py-2 text-sm outline-none",
          minHeight === "sm" && "min-h-20",
          minHeight === "md" && "min-h-32",
          minHeight === "lg" && "min-h-48",
        ),
      },
      handleKeyDown: (_view, event) => {
        if (onSubmit && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          onSubmit();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? "" : editor.getHTML()),
  });

  // Follow outside changes (cleared after sending, a canned response picked elsewhere).
  useEffect(() => {
    if (!editor) return;
    const current = editor.isEmpty ? "" : editor.getHTML();
    if (value !== current) editor.commands.setContent(value || "", { emitUpdate: false });
  }, [editor, value]);

  useImperativeHandle(
    ref,
    () => ({
      insertHtml: (html) => editor?.chain().focus().insertContent(html).run(),
      focus: () => editor?.commands.focus(),
      clear: () => editor?.commands.clearContent(true),
    }),
    [editor],
  );

  return (
    <div
      className={cn(
        "border-input focus-within:border-ring focus-within:ring-ring/50 rounded-md border shadow-xs focus-within:ring-[3px]",
        className,
      )}
    >
      {editor && <Toolbar editor={editor} />}
      <EditorContent editor={editor} className="[&_.ProseMirror-focused]:outline-none" />
    </div>
  );
});

function Toolbar({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      code: e.isActive("code"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      codeBlock: e.isActive("codeBlock"),
      link: e.isActive("link"),
    }),
  });
  const link = () => {
    if (s.link) return editor.chain().focus().unsetLink().run();
    const url = window.prompt("Link address (https://…)");
    if (url) editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
  };
  return (
    <div className="flex flex-wrap gap-0.5 border-b px-1.5 py-1" role="toolbar" aria-label="Formatting">
      <Btn label="Bold" active={s.bold} onClick={() => editor.chain().focus().toggleBold().run()}>
        <Bold />
      </Btn>
      <Btn label="Italic" active={s.italic} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <Italic />
      </Btn>
      <Btn label="Inline code" active={s.code} onClick={() => editor.chain().focus().toggleCode().run()}>
        <Code />
      </Btn>
      <Btn label="Bulleted list" active={s.bullet} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <List />
      </Btn>
      <Btn label="Numbered list" active={s.ordered} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
        <ListOrdered />
      </Btn>
      <Btn label="Quote" active={s.quote} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
        <Quote />
      </Btn>
      <Btn label="Code block" active={s.codeBlock} onClick={() => editor.chain().focus().toggleCodeBlock().run()}>
        <SquareCode />
      </Btn>
      <Btn label={s.link ? "Remove link" : "Link"} active={s.link} onClick={link}>
        {s.link ? <Unlink /> : <Link2 />}
      </Btn>
    </div>
  );
}

function Btn({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "text-muted-foreground hover:bg-accent hover:text-foreground grid size-7 place-items-center rounded [&_svg]:size-3.5",
        active && "bg-accent text-foreground",
      )}
    >
      {children}
    </button>
  );
}
