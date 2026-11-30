"use client";

import { FileText, Loader2, Paperclip, ShieldAlert, Trash2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import { deleteAttachmentAction } from "../metadata-actions";
import { uploadFile } from "../upload-client";

export interface AttachmentRow {
  id: string;
  filename: string;
  size: number;
  scanStatus: "PENDING" | "CLEAN" | "INFECTED" | "ERROR";
  uploadedBy: string | null;
}

/** Files attached to a page. Downloads go through the permission-checked /api/files route. */
export function AttachmentsSection({
  pageId,
  items,
  canEdit,
}: {
  pageId: string;
  items: AttachmentRow[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pending, start] = useTransition();

  async function upload(files: FileList | File[]) {
    setError(null);
    setBusy(true);
    try {
      for (const f of Array.from(files)) await uploadFile(pageId, f);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  if (!canEdit && items.length === 0) return null;
  return (
    <section
      className={`no-print mt-10 rounded-lg border p-4 ${dragging ? "border-primary bg-accent/40" : ""}`}
      aria-label="Attachments"
      data-testid="attachments"
      onDragOver={(e) => {
        if (!canEdit || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!canEdit) return;
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Paperclip className="size-4" aria-hidden /> Attachments
        </h2>
        {canEdit && (
          <>
            <input
              ref={input}
              type="file"
              multiple
              className="sr-only"
              aria-label="Upload attachment"
              onChange={(e) => e.target.files && void upload(e.target.files)}
            />
            <Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
              {busy ? <Loader2 className="animate-spin" /> : <Upload />} Upload
            </Button>
          </>
        )}
      </div>
      {canEdit && <p className="text-muted-foreground mt-1 text-xs">Drop files here. Every file is virus-scanned.</p>}
      {error && (
        <p role="alert" className="text-destructive mt-2 text-sm">
          {error}
        </p>
      )}
      {items.length > 0 && (
        <ul className="mt-3 divide-y text-sm">
          {items.map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-2" data-testid="attachment-row">
              <FileText className="text-muted-foreground size-4 shrink-0" aria-hidden />
              {a.scanStatus === "CLEAN" ? (
                <a href={`/api/files/${a.id}`} className="text-primary min-w-0 truncate hover:underline">
                  {a.filename}
                </a>
              ) : (
                <span className="min-w-0 truncate">{a.filename}</span>
              )}
              <span className="text-muted-foreground shrink-0 text-xs">{formatBytes(a.size)}</span>
              {a.scanStatus === "PENDING" && (
                <span className="text-muted-foreground shrink-0 text-xs" data-testid="scan-pending">
                  Scanning…
                </span>
              )}
              {(a.scanStatus === "INFECTED" || a.scanStatus === "ERROR") && (
                <span className="text-destructive flex shrink-0 items-center gap-1 text-xs" data-testid="scan-blocked">
                  <ShieldAlert className="size-3" aria-hidden />
                  {a.scanStatus === "INFECTED" ? "Blocked: virus found" : "Blocked: scan failed"}
                </span>
              )}
              {canEdit && (
                <Button
                  size="icon"
                  variant="ghost"
                  className="ml-auto"
                  aria-label={`Delete ${a.filename}`}
                  disabled={pending}
                  onClick={() => {
                    if (!confirm(`Delete "${a.filename}"?`)) return;
                    start(async () => {
                      const res = await deleteAttachmentAction({ id: a.id });
                      if (!res.ok) setError(res.error);
                      router.refresh();
                    });
                  }}
                >
                  <Trash2 />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
