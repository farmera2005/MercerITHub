import Link from "next/link";
import { BookOpen, FileText, Folder, Library } from "lucide-react";
import type { listFavorites } from "../service/personal";
import { bookUrl, chapterUrl, pageUrl, shelfUrl } from "../urls";

type Fav = Awaited<ReturnType<typeof listFavorites>>[number];

export function FavoritesList({ favorites }: { favorites: Fav[] }) {
  if (favorites.length === 0)
    return <p className="text-muted-foreground text-sm">Star a shelf, book, chapter or page to keep it here.</p>;
  return (
    <ul className="grid gap-1 text-sm">
      {favorites.map((f) => {
        const [href, label, Icon] = f.shelf
          ? [shelfUrl(f.shelf.slug), f.shelf.name, Library]
          : f.book
            ? [bookUrl(f.book.slug), f.book.name, BookOpen]
            : f.chapter
              ? [chapterUrl(f.chapter.book.slug, f.chapter.slug), f.chapter.name, Folder]
              : [pageUrl(f.page!.book.slug, f.page!.slug), f.page!.title, FileText];
        return (
          <li key={f.id}>
            <Link href={href} className="hover:bg-accent flex items-center gap-2 rounded px-2 py-1">
              <Icon className="text-muted-foreground size-4" aria-hidden />
              {label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
