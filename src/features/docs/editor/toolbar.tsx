"use client";

import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import {
  AlertTriangle,
  Bold,
  ChevronsDownUp,
  Code,
  FileInput,
  Info,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Octagon,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Table,
  Underline,
  Undo2,
  Unlink,
  Workflow,
} from "lucide-react";
import { cn } from "@/lib/utils";

const LANGUAGES = [
  "",
  "bash",
  "powershell",
  "sql",
  "json",
  "yaml",
  "xml",
  "javascript",
  "typescript",
  "python",
  "ini",
  "plaintext",
];

function Btn({
  label,
  active,
  onClick,
  children,
  disabled,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "hover:bg-accent inline-flex size-8 items-center justify-center rounded disabled:opacity-40",
        active && "bg-accent text-foreground",
      )}
    >
      {children}
    </button>
  );
}

const Sep = () => <span className="bg-border mx-1 h-5 w-px" aria-hidden />;

export function Toolbar({ editor, onLink, onInclude }: { editor: Editor; onLink: () => void; onInclude: () => void }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      block: e.isActive("heading", { level: 1 })
        ? "h1"
        : e.isActive("heading", { level: 2 })
          ? "h2"
          : e.isActive("heading", { level: 3 })
            ? "h3"
            : e.isActive("heading", { level: 4 })
              ? "h4"
              : "p",
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      link: e.isActive("link"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      task: e.isActive("taskList"),
      quote: e.isActive("blockquote"),
      codeBlock: e.isActive("codeBlock"),
      language: (e.getAttributes("codeBlock").language as string | null) ?? "",
      table: e.isActive("table"),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const c = () => editor.chain().focus();
  return (
    <div
      className="bg-background sticky top-14 z-10 flex flex-wrap items-center gap-0.5 border-b px-2 py-1"
      role="toolbar"
      aria-label="Formatting"
    >
      <select
        aria-label="Block type"
        value={s.block}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "p") c().setParagraph().run();
          else
            c()
              .setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 | 4 })
              .run();
        }}
        className="border-input h-8 rounded border bg-transparent px-1 text-sm"
      >
        <option value="p">Paragraph</option>
        <option value="h1">Heading 1</option>
        <option value="h2">Heading 2</option>
        <option value="h3">Heading 3</option>
        <option value="h4">Heading 4</option>
      </select>
      <Sep />
      <Btn label="Bold (Ctrl+B)" active={s.bold} onClick={() => c().toggleBold().run()}>
        <Bold className="size-4" />
      </Btn>
      <Btn label="Italic (Ctrl+I)" active={s.italic} onClick={() => c().toggleItalic().run()}>
        <Italic className="size-4" />
      </Btn>
      <Btn label="Underline (Ctrl+U)" active={s.underline} onClick={() => c().toggleUnderline().run()}>
        <Underline className="size-4" />
      </Btn>
      <Btn label="Strikethrough" active={s.strike} onClick={() => c().toggleStrike().run()}>
        <Strikethrough className="size-4" />
      </Btn>
      <Btn label="Inline code" active={s.code} onClick={() => c().toggleCode().run()}>
        <Code className="size-4" />
      </Btn>
      <Btn label="Link" active={s.link} onClick={onLink}>
        <Link2 className="size-4" />
      </Btn>
      {s.link && (
        <Btn label="Remove link" onClick={() => c().unsetLink().run()}>
          <Unlink className="size-4" />
        </Btn>
      )}
      <Sep />
      <Btn label="Bulleted list" active={s.bullet} onClick={() => c().toggleBulletList().run()}>
        <List className="size-4" />
      </Btn>
      <Btn label="Numbered list" active={s.ordered} onClick={() => c().toggleOrderedList().run()}>
        <ListOrdered className="size-4" />
      </Btn>
      <Btn label="Checklist" active={s.task} onClick={() => c().toggleTaskList().run()}>
        <ListChecks className="size-4" />
      </Btn>
      <Btn label="Quote" active={s.quote} onClick={() => c().toggleBlockquote().run()}>
        <Quote className="size-4" />
      </Btn>
      <Sep />
      <Btn label="Info callout" onClick={() => c().toggleCallout("info").run()}>
        <Info className="text-info size-4" />
      </Btn>
      <Btn label="Warning callout" onClick={() => c().toggleCallout("warning").run()}>
        <AlertTriangle className="text-warning size-4" />
      </Btn>
      <Btn label="Danger callout" onClick={() => c().toggleCallout("danger").run()}>
        <Octagon className="text-danger size-4" />
      </Btn>
      <Btn label="Collapsible section" onClick={() => c().setDetails().run()}>
        <ChevronsDownUp className="size-4" />
      </Btn>
      <Sep />
      <Btn label="Code block" active={s.codeBlock} onClick={() => c().toggleCodeBlock().run()}>
        <SquareCode className="size-4" />
      </Btn>
      {s.codeBlock && (
        <select
          aria-label="Code language"
          value={s.language}
          onChange={(e) =>
            c()
              .updateAttributes("codeBlock", { language: e.target.value || null })
              .run()
          }
          className="border-input h-8 rounded border bg-transparent px-1 text-sm"
        >
          {LANGUAGES.map((l) => (
            <option key={l} value={l}>
              {l || "auto"}
            </option>
          ))}
          <option value="mermaid">mermaid (diagram)</option>
        </select>
      )}
      <Btn
        label="Mermaid diagram"
        onClick={() =>
          c()
            .insertContent({
              type: "codeBlock",
              attrs: { language: "mermaid" },
              content: [{ type: "text", text: "graph TD\n  A[Start] --> B[End]" }],
            })
            .run()
        }
      >
        <Workflow className="size-4" />
      </Btn>
      <Btn
        label="Table"
        active={s.table}
        onClick={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
      >
        <Table className="size-4" />
      </Btn>
      {s.table && (
        <span className="flex items-center gap-0.5 text-xs">
          <button type="button" className="hover:bg-accent rounded px-1.5 py-1" onClick={() => c().addRowAfter().run()}>
            +row
          </button>
          <button
            type="button"
            className="hover:bg-accent rounded px-1.5 py-1"
            onClick={() => c().addColumnAfter().run()}
          >
            +col
          </button>
          <button type="button" className="hover:bg-accent rounded px-1.5 py-1" onClick={() => c().deleteRow().run()}>
            −row
          </button>
          <button
            type="button"
            className="hover:bg-accent rounded px-1.5 py-1"
            onClick={() => c().deleteColumn().run()}
          >
            −col
          </button>
          <button
            type="button"
            className="hover:bg-accent text-destructive rounded px-1.5 py-1"
            onClick={() => c().deleteTable().run()}
          >
            delete table
          </button>
        </span>
      )}
      <Btn label="Divider" onClick={() => c().setHorizontalRule().run()}>
        <Minus className="size-4" />
      </Btn>
      <Btn label="Include a section of another page" onClick={onInclude}>
        <FileInput className="size-4" />
      </Btn>
      <Sep />
      <Btn label="Undo (Ctrl+Z)" disabled={!s.canUndo} onClick={() => c().undo().run()}>
        <Undo2 className="size-4" />
      </Btn>
      <Btn label="Redo (Ctrl+Shift+Z)" disabled={!s.canRedo} onClick={() => c().redo().run()}>
        <Redo2 className="size-4" />
      </Btn>
    </div>
  );
}
