import Link from "next/link";
import { Tag } from "lucide-react";

export const tagHref = (name: string, value?: string) =>
  `/tags?${new URLSearchParams(value ? { name, value } : { name }).toString()}`;

/** Read-only tag chips linking to the tag browser. */
export function TagList({ tags }: { tags: Array<{ name: string; value: string }> }) {
  if (tags.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Tags" data-testid="tag-list">
      {tags.map((t) => (
        <li key={`${t.name}=${t.value}`}>
          <Link
            href={tagHref(t.name, t.value || undefined)}
            className="bg-muted hover:bg-accent inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
          >
            <Tag className="size-3" aria-hidden />
            <span className="font-medium">{t.name}</span>
            {t.value && <span className="text-muted-foreground">: {t.value}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}
