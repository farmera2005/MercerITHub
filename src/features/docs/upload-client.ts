/** Browser helper: uploads one file to a page through POST /api/files. */
export interface UploadedFile {
  id: string;
  url: string;
  filename: string;
  kind: "IMAGE" | "FILE";
  size: number;
  scanStatus: string;
}

export async function uploadFile(pageId: string, file: File): Promise<UploadedFile> {
  const body = new FormData();
  body.set("pageId", pageId);
  body.set("file", file, file.name);
  const res = await fetch("/api/files", { method: "POST", body });
  if (!res.ok) {
    const problem = (await res.json().catch(() => null)) as { detail?: string; title?: string } | null;
    throw new Error(problem?.detail ?? problem?.title ?? `Upload failed (${res.status}).`);
  }
  return (await res.json()) as UploadedFile;
}
