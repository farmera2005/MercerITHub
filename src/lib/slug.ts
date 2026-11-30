/** "Firewall Rules (HQ) – 2026" → "firewall-rules-hq-2026". ASCII only, max 80 chars. */
export function slugify(input: string): string {
  const s = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return s || "untitled";
}

/** First of slug, slug-2, slug-3… that `taken` doesn't contain. */
export function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
  const slug = slugify(base);
  if (!taken.has(slug)) return slug;
  for (let i = 2; ; i++) {
    const candidate = `${slug.slice(0, 76)}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}
