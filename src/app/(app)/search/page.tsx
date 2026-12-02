import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen, FileText, FolderOpen, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SensitiveBadge } from "@/features/docs/components/status-badge";
import { SearchInput } from "@/features/docs/search/parse";
import { hybridSearchDocs } from "@/features/ai/hybrid-search";
import { AskPanel } from "@/features/ai/components/ask-panel";
import { featureOn, loadAiSettings } from "@/features/ai/settings";
import { can } from "@/server/authz";
import { Snippet } from "@/features/docs/search/snippet";
import { tagIndex } from "@/features/docs/service/metadata";
import { listBooks, listShelves } from "@/features/docs/service/tree";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Search" };

const TYPE_ICON = { page: FileText, chapter: FolderOpen, book: BookOpen } as const;
const selectClass = "border-input h-9 rounded-md border bg-transparent px-2 text-sm";

export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  const actor = await requireActor();
  const raw = Object.fromEntries(
    Object.entries(await searchParams).flatMap(([k, v]) => {
      const value = Array.isArray(v) ? v[0] : v;
      return value ? [[k, value]] : [];
    }),
  );
  const parsedInput = SearchInput.safeParse(raw);
  const input = parsedInput.success ? parsedInput.data : SearchInput.parse({ q: raw.q?.slice(0, 500) ?? "" });
  const [response, books, shelves, tags, ai] = await Promise.all([
    hybridSearchDocs(actor, input),
    listBooks(actor),
    listShelves(actor),
    tagIndex(actor),
    loadAiSettings(),
  ]);
  const canAsk = can(actor, "ai.ask") && featureOn(ai, "ask");
  const { results, total, page, pageSize, ms, semantic } = response;
  const pages = Math.ceil(total / pageSize);
  const link = (p: number) => {
    const params = new URLSearchParams({ ...raw, page: String(p) });
    return `/search?${params.toString()}`;
  };
  const searched = !!(input.q || input.tag || input.book || input.shelf || input.after);

  return (
    <main className="mx-auto grid w-full max-w-4xl gap-6 p-6">
      <h1 className="text-2xl font-semibold">Search</h1>
      <form action="/search" className="grid gap-3" role="search">
        <div className="flex gap-2">
          <Input
            name="q"
            defaultValue={input.q}
            placeholder='Words, "exact phrase", -exclude, or operators like tag:system=Plex'
            aria-label="Search text"
            autoFocus={!searched}
          />
          <Button type="submit">
            <Search /> Search
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <select name="type" defaultValue={input.type ?? ""} aria-label="Type" className={selectClass}>
            <option value="">All types</option>
            <option value="page">Pages</option>
            <option value="chapter">Chapters</option>
            <option value="book">Books</option>
          </select>
          <select name="shelf" defaultValue={input.shelf ?? ""} aria-label="Shelf" className={selectClass}>
            <option value="">All shelves</option>
            {shelves.map((s) => (
              <option key={s.id} value={s.slug}>
                {s.name}
              </option>
            ))}
          </select>
          <select name="book" defaultValue={input.book ?? ""} aria-label="Book" className={selectClass}>
            <option value="">All books</option>
            {books.map((b) => (
              <option key={b.id} value={b.slug}>
                {b.name}
              </option>
            ))}
          </select>
          <Input
            name="tag"
            defaultValue={input.tag ?? ""}
            placeholder="Tag (name or name=value)"
            aria-label="Tag"
            list="search-tag-names"
            className="w-56"
          />
          <datalist id="search-tag-names">
            {tags.flatMap((t) => [
              <option key={t.name} value={t.name} />,
              ...t.values
                .filter((v) => v.value)
                .map((v) => <option key={`${t.name}=${v.value}`} value={`${t.name}=${v.value}`} />),
            ])}
          </datalist>
          <label className="flex items-center gap-2">
            <span className="text-muted-foreground">Updated after</span>
            <Input
              type="date"
              name="after"
              defaultValue={input.after ?? ""}
              className="w-40"
              aria-label="Updated after"
            />
          </label>
        </div>
      </form>
      {canAsk && input.q.trim() && <AskPanel key={input.q} question={input.q} autoStart={raw.ask === "1"} />}

      {searched && (
        <p className="text-muted-foreground text-sm" data-testid="search-summary">
          {total === 0 ? "No results." : `${total} result${total === 1 ? "" : "s"}`}
          {total > 0 && <span className="ml-1">({ms} ms)</span>}
          {semantic && (
            <span className="ml-1" data-testid="search-semantic">
              · includes pages that match by meaning
            </span>
          )}
        </p>
      )}

      <ol className="grid gap-5" data-testid="search-results">
        {results.map((r) => {
          const Icon = TYPE_ICON[r.type];
          return (
            <li key={`${r.type}:${r.id}`} className="grid gap-1" data-testid="search-result">
              <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
                <Icon className="size-3.5" aria-hidden />
                <span className="capitalize">{r.type}</span>
                {[...r.context, r.section].filter(Boolean).map((c, i) => (
                  <span key={i}>› {c}</span>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Link href={r.url} className="text-primary text-base font-medium hover:underline">
                  {r.title}
                </Link>
                {r.isSensitive && <SensitiveBadge />}
              </div>
              {r.snippet.length > 0 && (
                <p className="text-muted-foreground text-sm leading-6">
                  <Snippet segments={r.snippet} />
                </p>
              )}
            </li>
          );
        })}
      </ol>

      {pages > 1 && (
        <nav className="flex items-center gap-2 text-sm" aria-label="Pages">
          {page > 1 && (
            <Button asChild variant="outline" size="sm">
              <Link href={link(page - 1)}>Previous</Link>
            </Button>
          )}
          <span className="text-muted-foreground">
            Page {page} of {pages}
          </span>
          {page < pages && (
            <Button asChild variant="outline" size="sm">
              <Link href={link(page + 1)}>Next</Link>
            </Button>
          )}
        </nav>
      )}
    </main>
  );
}
