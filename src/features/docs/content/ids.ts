import { ANCHORED_TYPES, type PMDoc, type PMNode } from "./types";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const anchored = new Set<string>(ANCHORED_TYPES);

/** Short, URL-friendly block id that is also a valid HTML id (starts with a letter). */
export function newBlockId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8)); // browser and Node
  return "b" + Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

const VALID_ID = /^[A-Za-z][A-Za-z0-9_-]{0,79}$/;

/**
 * After a Markdown round trip most blocks have lost their ids. Give each block without an id
 * the id of the matching block in the previous version: same type and same text first, then
 * same type at the same position. Unchanged paragraphs keep their #anchors.
 */
export function reconcileBlockIds(previous: PMDoc | null | undefined, next: PMDoc): PMDoc {
  if (!previous) return next;
  type Old = { id: string; text: string; used: boolean };
  const byType = new Map<string, Old[]>();
  const textOf = (n: PMNode): string =>
    (n.type === "text" ? (n.text ?? "") : (n.content ?? []).map(textOf).join(" ")).replace(/\s+/g, " ").trim();
  const collect = (n: PMNode) => {
    if (anchored.has(n.type) && typeof n.attrs?.id === "string") {
      const list = byType.get(n.type) ?? [];
      list.push({ id: n.attrs.id, text: textOf(n), used: false });
      byType.set(n.type, list);
    }
    n.content?.forEach(collect);
  };
  collect(previous);
  const nextNodes: PMNode[] = [];
  const gather = (n: PMNode) => {
    if (anchored.has(n.type)) nextNodes.push(n);
    n.content?.forEach(gather);
  };
  const copy = JSON.parse(JSON.stringify(next)) as PMDoc;
  gather(copy);
  for (const n of nextNodes)
    if (typeof n.attrs?.id === "string") byType.get(n.type)?.forEach((o) => o.id === n.attrs!.id && (o.used = true));
  // pass 1: same type + same text
  for (const n of nextNodes) {
    if (n.attrs?.id) continue;
    const match = byType.get(n.type)?.find((o) => !o.used && o.text === textOf(n));
    if (match) {
      match.used = true;
      n.attrs = { ...n.attrs, id: match.id };
    }
  }
  // pass 2: same type at the same position among blocks of that type
  const ordinal = new Map<string, number>();
  for (const n of nextNodes) {
    const i = ordinal.get(n.type) ?? 0;
    ordinal.set(n.type, i + 1);
    if (n.attrs?.id) continue;
    const old = byType.get(n.type)?.[i];
    if (old && !old.used) {
      old.used = true;
      n.attrs = { ...n.attrs, id: old.id };
    }
  }
  return copy;
}

/**
 * Gives every anchored block a stable id. Keeps valid existing ids (incl. imported
 * BookStack "bkmrk-…" ones) and replaces missing, invalid or duplicate ones.
 * Returns a new document; the input is not modified.
 */
export function ensureBlockIds(doc: PMDoc): PMDoc {
  const seen = new Set<string>();
  const walk = (node: PMNode): PMNode => {
    let attrs = node.attrs;
    if (anchored.has(node.type)) {
      const id = typeof node.attrs?.id === "string" ? node.attrs.id : "";
      const fresh = VALID_ID.test(id) && !seen.has(id) ? id : newBlockId();
      seen.add(fresh);
      attrs = { ...node.attrs, id: fresh };
    }
    return { ...node, ...(attrs ? { attrs } : {}), ...(node.content ? { content: node.content.map(walk) } : {}) };
  };
  return walk(doc) as PMDoc;
}
