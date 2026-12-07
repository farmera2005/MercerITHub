"use client";

import { Lock, MessageSquare, Paperclip, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/rich-text-editor";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { addCommentAction } from "../ticket-actions";
import { uploadTicketFile, type UploadedFile } from "../upload-client";
import { Select } from "./admin/ui";
import { usePortalLinks } from "./portal-links";

export interface CannedOption {
  id: string;
  title: string;
  shortcut: string | null;
  bodyHtml: string;
}

/**
 * Replying on a ticket. Agents switch between a public reply and an internal note (r / n), can
 * insert a canned response and mention colleagues in notes. Ctrl+Enter sends.
 */
export function ReplyBox({
  ticketId,
  canNote,
  canned = [],
  agents = [],
  onReplyingChange,
  placeholder,
  notesOnly = false,
}: {
  ticketId: string;
  canNote: boolean;
  /** Problems and changes are IT's own records: nobody to reply to, internal notes only. */
  notesOnly?: boolean;
  canned?: CannedOption[];
  agents?: Array<{ id: string; name: string }>;
  onReplyingChange?: (replying: boolean) => void;
  placeholder?: string;
}) {
  const router = useRouter();
  const links = usePortalLinks();
  const editor = useRef<RichTextEditorHandle>(null);
  const [mode, setMode] = useState<"PUBLIC" | "INTERNAL">(notesOnly && canNote ? "INTERNAL" : "PUBLIC");
  const [html, setHtml] = useState("");
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const [cannedId, setCannedId] = useState<string>();
  const [mentions, setMentions] = useState<string[]>([]);
  const [noAi, setNoAi] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  useEffect(() => {
    onReplyingChange?.(html.length > 0);
  }, [html, onReplyingChange]);

  // The AI panel's "Use in reply" (Phase 3): the draft lands here, as a public reply to edit.
  useEffect(() => {
    const onDraft = (e: Event) => {
      const draft = (e as CustomEvent<{ ticketId: string; html: string }>).detail;
      if (draft.ticketId !== ticketId || notesOnly) return;
      setMode("PUBLIC");
      editor.current?.insertHtml(draft.html);
      editor.current?.focus();
    };
    window.addEventListener("ithub:draft-reply", onDraft);
    return () => window.removeEventListener("ithub:draft-reply", onDraft);
  }, [ticketId, notesOnly]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      if ((e.key === "r" && !notesOnly) || (e.key === "n" && canNote)) {
        e.preventDefault();
        setMode(e.key === "n" ? "INTERNAL" : "PUBLIC");
        editor.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canNote, notesOnly]);

  async function attach(list: FileList | null) {
    if (!list?.length) return;
    setUploading(true);
    setError(undefined);
    try {
      for (const f of Array.from(list)) {
        const up = await uploadTicketFile(f, undefined, links.files);
        setFiles((x) => [...x, up]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    }
    setUploading(false);
  }

  async function send() {
    if (pending || (!html && !files.length)) return;
    setPending(true);
    setError(undefined);
    setNotice(undefined);
    const res = await addCommentAction({
      ticketId,
      bodyHtml: html,
      visibility: mode,
      attachmentIds: files.map((f) => f.id),
      cannedResponseId: cannedId,
      mentionIds: mode === "INTERNAL" ? mentions : [],
      doNotSendToAi: canNote && noAi,
    });
    setPending(false);
    if (!res.ok) return setError(res.error);
    setHtml("");
    setFiles([]);
    setCannedId(undefined);
    setMentions([]);
    setNoAi(false);
    if (res.data.newTicket) {
      setNotice(`This ticket was closed, so your message started a new one: ${res.data.newTicket.key}.`);
      router.push(links.ticket(res.data.newTicket.key));
      return;
    }
    router.refresh();
  }

  const note = mode === "INTERNAL";
  return (
    <div
      className={cn("grid gap-2 rounded-lg border p-3", note && "border-warning/50 bg-warning-muted/40")}
      data-testid="reply-box"
    >
      {canNote && !notesOnly && (
        <div className="flex gap-1" role="tablist" aria-label="Reply or note">
          <Button
            type="button"
            role="tab"
            aria-selected={!note}
            size="sm"
            variant={note ? "ghost" : "secondary"}
            onClick={() => setMode("PUBLIC")}
          >
            <MessageSquare aria-hidden /> Reply to requester{" "}
            <kbd className="text-muted-foreground ml-1 text-[10px]">r</kbd>
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={note}
            size="sm"
            variant={note ? "secondary" : "ghost"}
            onClick={() => setMode("INTERNAL")}
          >
            <Lock aria-hidden /> Internal note <kbd className="text-muted-foreground ml-1 text-[10px]">n</kbd>
          </Button>
        </div>
      )}
      <RichTextEditor
        ref={editor}
        value={html}
        onChange={setHtml}
        minHeight="sm"
        aria-label={note ? "Internal note" : "Reply"}
        placeholder={note ? "Only IT sees internal notes." : (placeholder ?? "Write a reply…")}
        onSubmit={send}
        className="bg-background"
      />
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2 text-xs">
          {files.map((f) => (
            <li key={f.id} className="bg-muted flex items-center gap-1 rounded px-2 py-1">
              {f.filename} <span className="text-muted-foreground">{formatBytes(f.size)}</span>
              <button
                type="button"
                aria-label={`Remove ${f.filename}`}
                onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {note && agents.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">Mention:</span>
          {agents.map((a) => (
            <label key={a.id} className="flex items-center gap-1">
              <input
                type="checkbox"
                className="accent-primary size-3.5"
                checked={mentions.includes(a.id)}
                onChange={(e) => setMentions((m) => (e.target.checked ? [...m, a.id] : m.filter((x) => x !== a.id)))}
              />
              @{a.name}
            </label>
          ))}
        </div>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          onClick={send}
          disabled={pending || uploading || (!html && !files.length)}
          data-testid="send-reply"
        >
          {pending ? "Sending…" : note ? "Add note" : "Send reply"}
        </Button>
        {canNote && (
          <label className="text-muted-foreground flex items-center gap-1 text-sm" title="Keep this message out of AI">
            <input
              type="checkbox"
              className="accent-primary size-3.5"
              checked={noAi}
              onChange={(e) => setNoAi(e.target.checked)}
              data-testid="no-ai"
            />
            Don&apos;t send to AI
          </label>
        )}
        <label className="text-muted-foreground hover:text-foreground flex cursor-pointer items-center gap-1 text-sm">
          <Paperclip className="size-4" aria-hidden />
          {uploading ? "Uploading…" : "Attach files"}
          <input type="file" multiple className="sr-only" onChange={(e) => attach(e.target.files)} />
        </label>
        {canned.length > 0 && (
          <Select
            aria-label="Canned response"
            className="ml-auto h-8 w-56"
            value=""
            onChange={(e) => {
              const c = canned.find((x) => x.id === e.target.value);
              if (!c) return;
              editor.current?.insertHtml(c.bodyHtml);
              setCannedId(c.id);
            }}
          >
            <option value="">Insert a canned response…</option>
            {canned.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
                {c.shortcut ? ` (/${c.shortcut})` : ""}
              </option>
            ))}
          </Select>
        )}
        <span className="text-muted-foreground text-xs">Ctrl+Enter sends</span>
      </div>
    </div>
  );
}
