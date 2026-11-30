import type { Metadata } from "next";
import Link from "next/link";
import { Tag } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Breadcrumbs } from "@/features/docs/components/breadcrumbs";
import { tagHref } from "@/features/docs/components/tag-list";
import { itemsWithTag, tagIndex } from "@/features/docs/service/metadata";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Tags" };

const TYPE_LABEL = { SHELF: "Shelf", BOOK: "Book", CHAPTER: "Chapter", PAGE: "Page" } as const;
const TYPES = Object.keys(TYPE_LABEL) as Array<keyof typeof TYPE_LABEL>;

/** Tag browser: names → values → tagged items, with a type filter. */
export default async function TagsPage({ searchParams }: PageProps<"/tags">) {
  const actor = await requireActor();
  const sp = await searchParams;
  const name = typeof sp.name === "string" ? sp.name : undefined;
  const value = typeof sp.value === "string" ? sp.value : undefined;
  const type = TYPES.find((t) => t === sp.type);
  const index = await tagIndex(actor);

  if (!name) {
    return (
      <main className="mx-auto grid w-full max-w-4xl gap-6 p-6">
        <h1 className="text-2xl font-semibold">Tags</h1>
        {index.length === 0 && (
          <p className="text-muted-foreground">No tags yet. Add them from an item&apos;s edit or details page.</p>
        )}
        <ul className="grid gap-4" data-testid="tag-index">
          {index.map((t) => (
            <li key={t.name} className="grid gap-1.5">
              <Link href={tagHref(t.name)} className="flex items-center gap-2 font-medium hover:underline">
                <Tag className="size-4" aria-hidden /> {t.name}
                <span className="text-muted-foreground text-sm font-normal">({t.total})</span>
              </Link>
              <div className="flex flex-wrap gap-1.5 pl-6">
                {t.values
                  .filter((v) => v.value)
                  .map((v) => (
                    <Link
                      key={v.value}
                      href={tagHref(t.name, v.value)}
                      className="bg-muted hover:bg-accent rounded-md border px-2 py-0.5 text-xs"
                    >
                      {v.value} <span className="text-muted-foreground">{v.count}</span>
                    </Link>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      </main>
    );
  }

  const entry = index.find((e) => e.name.toLowerCase() === name.toLowerCase());
  const items = (await itemsWithTag(actor, name, value)).filter((i) => !type || i.type === type);
  const base = (t?: string) => {
    const p = new URLSearchParams({ name, ...(value ? { value } : {}), ...(t ? { type: t } : {}) });
    return `/tags?${p.toString()}`;
  };
  return (
    <main className="mx-auto grid w-full max-w-4xl gap-6 p-6">
      <Breadcrumbs
        items={[
          { label: "Tags", href: "/tags" },
          ...(value ? [{ label: name, href: tagHref(name) }, { label: value }] : [{ label: name }]),
        ]}
      />
      <h1 className="text-2xl font-semibold">
        {name}
        {value && <span className="text-muted-foreground">: {value}</span>}
      </h1>
      {!value && entry && entry.values.some((v) => v.value) && (
        <div className="flex flex-wrap gap-1.5" aria-label="Values">
          {entry.values
            .filter((v) => v.value)
            .map((v) => (
              <Link
                key={v.value}
                href={tagHref(entry.name, v.value)}
                className="bg-muted hover:bg-accent rounded-md border px-2 py-0.5 text-sm"
              >
                {v.value} <span className="text-muted-foreground">{v.count}</span>
              </Link>
            ))}
        </div>
      )}
      <nav className="flex flex-wrap gap-1 text-sm" aria-label="Filter by type">
        <Link href={base()} className={`rounded-md px-2 py-1 ${!type ? "bg-accent font-medium" : "hover:bg-accent"}`}>
          All
        </Link>
        {TYPES.map((t) => (
          <Link
            key={t}
            href={base(t)}
            className={`rounded-md px-2 py-1 ${type === t ? "bg-accent font-medium" : "hover:bg-accent"}`}
          >
            {TYPE_LABEL[t]}s
          </Link>
        ))}
      </nav>
      {items.length === 0 ? (
        <p className="text-muted-foreground">Nothing you can see has this tag.</p>
      ) : (
        <ul className="divide-y rounded-lg border" data-testid="tagged-items">
          {items.map((i) => (
            <li key={`${i.type}:${i.id}:${i.tagValue}`} className="flex items-center gap-3 px-4 py-2.5">
              <Badge variant="outline" className="w-16 justify-center">
                {TYPE_LABEL[i.type]}
              </Badge>
              <Link href={i.url} className="font-medium hover:underline">
                {i.name}
              </Link>
              {i.context && <span className="text-muted-foreground text-sm">in {i.context}</span>}
              {!value && i.tagValue && <span className="text-muted-foreground ml-auto text-xs">{i.tagValue}</span>}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
