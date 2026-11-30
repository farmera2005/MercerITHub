/** Right sidebar: table of contents from the rendered page's headings (each has a stable id). */

export interface TocItem {
  id: string;
  level: number;
  text: string;
}

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();

/** Extracts h1–h4 with ids from sanitized HTML. */
export function tocFromHtml(html: string): TocItem[] {
  const items: TocItem[] = [];
  for (const m of html.matchAll(/<h([1-4])\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g)) {
    const text = decode(m[3] ?? "");
    if (text) items.push({ level: Number(m[1]), id: m[2]!, text });
  }
  return items;
}

export function PageToc({ items }: { items: TocItem[] }) {
  const min = Math.min(...items.map((i) => i.level));
  return (
    <nav aria-label="On this page" className="no-print text-sm">
      <h2 className="text-muted-foreground mb-2 text-xs font-semibold tracking-wide uppercase">On this page</h2>
      <ul className="grid gap-1">
        {items.map((i) => (
          <li key={i.id} style={{ paddingLeft: `${(i.level - min) * 0.75}rem` }}>
            <a href={`#${i.id}`} className="text-muted-foreground hover:text-foreground line-clamp-2">
              {i.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
