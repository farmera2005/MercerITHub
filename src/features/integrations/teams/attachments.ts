import "server-only";
import { uploadTicketFile } from "@/features/tickets/service/files";
import type { Actor } from "@/server/actor";
import { logger } from "@/server/logger";
import { getSetting } from "@/server/settings";

/**
 * Screenshots pasted into the bot's chat (PLAN.md §13.1 D): Teams sends each as an attachment
 * the bot downloads with its own token. They're stored like any uploaded file (scanned before
 * anyone can open them) and attached to the ticket the person opens. Other files go in the tab.
 */

export const MAX_IMAGES = 5;

export interface TeamsAttachment {
  contentType?: string;
  contentUrl?: string;
  name?: string;
}

/**
 * The images worth downloading: Teams' own attachment addresses only, on the same host as the
 * conversation's service address, so the bot's token never goes anywhere else.
 */
export function imageAttachments(
  attachments: readonly TeamsAttachment[] | undefined,
  serviceUrl: string,
): Array<{ url: string; name?: string }> {
  let origin: string;
  try {
    origin = new URL(serviceUrl).origin;
  } catch {
    return [];
  }
  const out: Array<{ url: string; name?: string }> = [];
  for (const a of attachments ?? []) {
    if (!a.contentType?.toLowerCase().startsWith("image/") || !a.contentUrl) continue;
    let url: URL;
    try {
      url = new URL(a.contentUrl);
    } catch {
      continue;
    }
    if (url.origin !== origin || url.username || url.password) continue;
    if (out.some((o) => o.url === url.href)) continue;
    out.push({ url: url.href, name: a.name || undefined });
    if (out.length === MAX_IMAGES) break;
  }
  return out;
}

const SIGNATURES: Array<{ type: string; ext: string; test: (b: Uint8Array) => boolean }> = [
  { type: "image/png", ext: "png", test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { type: "image/jpeg", ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: "image/gif", ext: "gif", test: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 },
  {
    type: "image/webp",
    ext: "webp",
    test: (b) =>
      b[0] === 0x52 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x46 &&
      b[8] === 0x57 &&
      b[9] === 0x45 &&
      b[10] === 0x42 &&
      b[11] === 0x50,
  },
];

/** What the bytes are (Teams often says only "image/*"): PNG, JPEG, GIF or WebP, else null. */
export function sniffImage(bytes: Uint8Array): { type: string; ext: string } | null {
  const hit = SIGNATURES.find((s) => s.test(bytes));
  return hit ? { type: hit.type, ext: hit.ext } : null;
}

/** A file name for the ticket: Teams' own when it gave one (with the right extension), else "Screenshot N". */
export function screenshotName(name: string | undefined, n: number, ext: string): string {
  const base = (name ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .trim()
    .slice(0, 80);
  return `${base || `Screenshot ${n}`}.${ext}`;
}

/** Reads a response's body up to `max` bytes; null when it's bigger. */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > max) return null;
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * Downloads the message's screenshots and stores each as the person's upload (not yet on a
 * ticket). Returns the files saved, and how many couldn't be (too big, not an image, a failure).
 */
export async function saveScreenshots(
  actor: Actor,
  images: Array<{ url: string; name?: string }>,
  botToken: () => Promise<string>,
  fetchFn: typeof fetch = fetch,
): Promise<{ files: Array<{ id: string; name: string }>; skipped: number }> {
  const files: Array<{ id: string; name: string }> = [];
  let skipped = 0;
  if (!images.length) return { files, skipped };
  // Held in memory while it's checked: the upload limit, at most 20 MB (a screenshot is far less).
  const max = Math.min(await getSetting("files.maxUploadMb"), 20) * 1024 * 1024;
  for (const [i, img] of images.entries()) {
    try {
      const res = await fetchFn(img.url, {
        headers: { authorization: `Bearer ${await botToken()}` },
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = await readCapped(res, max);
      const kind = bytes && sniffImage(bytes);
      if (!bytes || !kind) {
        skipped++;
        continue;
      }
      const name = screenshotName(img.name, i + 1, kind.ext);
      const saved = await uploadTicketFile(actor, { file: new File([bytes as BlobPart], name, { type: kind.type }) });
      files.push({ id: saved.id, name: saved.filename });
    } catch (err) {
      skipped++;
      logger.warn({ err: (err as Error).message }, "Teams: couldn't save a pasted screenshot");
    }
  }
  return { files, skipped };
}
