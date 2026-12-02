// The AI stand-in's embeddings (development and tests only): feature hashing of the words, so text
// sharing words lands close. Shared by docker/dev/ai/server.mjs and scripts/bench-hybrid.ts.
import { createHash } from "node:crypto";

export const DIMS = 1024;

const STOP = new Set(
  "a an the and or of to in on for with is are was be by at as it this that from how do does i my our your we you can not no what when where which who why will".split(
    " ",
  ),
);
const stem = (w) => w.replace(/(ing|ed|es|s)$/, "");
export const words = (t) =>
  (
    String(t)
      .toLowerCase()
      .match(/[a-z0-9]{2,}/g) ?? []
  )
    .filter((w) => !STOP.has(w))
    .map(stem);
export const tokens = (t) => Math.max(1, Math.ceil(String(t).length / 4));

/** Feature hashing: each word adds ±1 to two dimensions; L2-normalized. */
export function embedText(text, dims = DIMS) {
  const v = new Array(dims).fill(0);
  const ws = words(text);
  for (const w of ws) {
    const h = createHash("sha256").update(w).digest();
    for (let k = 0; k < 2; k++) {
      const i = h.readUInt32BE(k * 4) % dims;
      v[i] += h[8 + k] & 1 ? 1 : -1;
    }
  }
  if (!ws.length) v[0] = 1;
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

/** How many (stemmed, non-stop) words two texts share. */
export function overlap(a, b) {
  const B = new Set(words(b));
  return words(a).filter((w) => B.has(w)).length;
}
