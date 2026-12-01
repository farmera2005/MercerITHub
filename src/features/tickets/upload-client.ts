import type { UploadedFile } from "@/features/docs/upload-client";

/** Browser helper: uploads a file for a ticket (or for one not created yet) via POST /api/files. */
export async function uploadTicketFile(file: File, ticketId?: string): Promise<UploadedFile> {
  const body = new FormData();
  body.set("for", "ticket");
  if (ticketId) body.set("ticketId", ticketId);
  body.set("file", file, file.name);
  const res = await fetch("/api/files", { method: "POST", body });
  if (!res.ok) {
    const problem = (await res.json().catch(() => null)) as { detail?: string; title?: string } | null;
    throw new Error(problem?.detail ?? problem?.title ?? `Upload failed (${res.status}).`);
  }
  return (await res.json()) as UploadedFile;
}

export type { UploadedFile };
