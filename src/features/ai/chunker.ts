import { createHash } from "node:crypto";
import { maskSecrets } from "./mask";

/**
 * Splits a page into retrieval chunks (PLAN.md §12.2): at headings, about 300 to 800 tokens,
 * merging small sections and splitting long ones at block boundaries. Pure.
 *
 * Input is the page's search blocks (`page_blocks`): the page's own content only, since includes
 * aren't indexed there (an include's text belongs to its source page: proposal H). Text is masked
 * here, so the hash, the index and the embeddings never hold a secret.
 */

export const CHUNK_MIN_TOKENS = 300;
export const CHUNK_MAX_TOKENS = 800;

export interface ChunkBlock {
  anchor: string;
  kind: string; // BlockKind
  headingPath: string;
  text: string;
}

export interface ChunkMeta {
  pageTitle: string;
  bookName: string;
  chapterName?: string | null;
  shelfNames: string[];
  tags: string[];
}

export interface Chunk {
  position: number;
  anchor: string;
  anchors: string[];
  headingPath: string;
  contextPrefix: string;
  text: string;
  tokenCount: number;
  contentHash: string;
}

/** A rough token count (about 4 characters per token for English text). */
export const estimateTokens = (s: string) => Math.max(1, Math.ceil(s.length / 4));

interface Piece {
  blocks: ChunkBlock[];
  tokens: number;
}

const tokensOf = (blocks: ChunkBlock[]) => blocks.reduce((n, b) => n + estimateTokens(b.text) + 1, 0);

/** Sections start at each heading. */
function sections(blocks: ChunkBlock[]): Piece[] {
  const out: Piece[] = [];
  let cur: ChunkBlock[] = [];
  for (const b of blocks) {
    if (b.kind === "HEADING" && cur.length) {
      out.push({ blocks: cur, tokens: tokensOf(cur) });
      cur = [];
    }
    cur.push(b);
  }
  if (cur.length) out.push({ blocks: cur, tokens: tokensOf(cur) });
  return out;
}

/** A section over the maximum is split at block boundaries (a single huge block stays whole). */
function splitLong(p: Piece): Piece[] {
  if (p.tokens <= CHUNK_MAX_TOKENS) return [p];
  const out: Piece[] = [];
  let cur: ChunkBlock[] = [];
  for (const b of p.blocks) {
    if (cur.length && tokensOf([...cur, b]) > CHUNK_MAX_TOKENS) {
      out.push({ blocks: cur, tokens: tokensOf(cur) });
      cur = [];
    }
    cur.push(b);
  }
  if (cur.length) out.push({ blocks: cur, tokens: tokensOf(cur) });
  return out;
}

/** Small pieces are merged with the next ones while the result stays under the maximum. */
function merge(pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    if (last && last.tokens < CHUNK_MIN_TOKENS && last.tokens + p.tokens <= CHUNK_MAX_TOKENS) {
      last.blocks.push(...p.blocks);
      last.tokens += p.tokens;
    } else out.push({ blocks: [...p.blocks], tokens: p.tokens });
  }
  // A small last piece joins the one before it, if it fits.
  const last = out[out.length - 1];
  const before = out[out.length - 2];
  if (last && before && last.tokens < CHUNK_MIN_TOKENS && before.tokens + last.tokens <= CHUNK_MAX_TOKENS) {
    before.blocks.push(...last.blocks);
    before.tokens += last.tokens;
    out.pop();
  }
  return out;
}

const pathOf = (first: ChunkBlock) =>
  first.kind === "HEADING" ? [first.headingPath, first.text].filter(Boolean).join(" › ") : first.headingPath;

export function contextPrefix(meta: ChunkMeta, headingPath: string): string {
  const parts = [meta.shelfNames.join(" / "), meta.bookName, meta.chapterName, meta.pageTitle, headingPath].filter(
    (p): p is string => !!p && p.trim() !== "",
  );
  return parts.join(" > ") + (meta.tags.length ? ` [${meta.tags.join(", ")}]` : "");
}

export function chunkPage(blocks: ChunkBlock[], meta: ChunkMeta): Chunk[] {
  const usable = blocks.filter((b) => b.text.trim() !== "");
  const pieces = merge(sections(usable).flatMap(splitLong));
  return pieces.map((p, position) => {
    const headingPath = maskSecrets(pathOf(p.blocks[0]!)).text;
    const prefix = maskSecrets(contextPrefix(meta, headingPath)).text;
    // Blocks are separated by a blank line, and have none inside, so the text splits back into
    // its blocks (a citation's block index is then the block's anchor).
    const text = maskSecrets(p.blocks.map((b) => b.text.replace(/\n{2,}/g, "\n")).join("\n\n")).text;
    return {
      position,
      anchor: p.blocks[0]!.anchor,
      anchors: p.blocks.map((b) => b.anchor),
      headingPath,
      contextPrefix: prefix,
      text,
      tokenCount: estimateTokens(text),
      contentHash: createHash("sha256").update(`${prefix}\n${text}`).digest("hex"),
    };
  });
}

/** What's embedded for a chunk: its place in the docs, then its text. */
export const embeddingText = (c: Pick<Chunk, "contextPrefix" | "text">) => `${c.contextPrefix}\n\n${c.text}`;

/** A chunk's text, one entry per block (the inverse of the join above), aligned with `anchors`. */
export const chunkBlocks = (text: string) => text.split("\n\n");
